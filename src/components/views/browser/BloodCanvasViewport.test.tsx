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
      engine: 'blood',
    });
    ipcMocks.dispatchBloodBrowserInput.mockResolvedValue({
      ok: true,
      surfaceId: 'surf-blood-1',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAC',
      mimeType: 'image/png',
      width: 1000,
      height: 600,
      engine: 'blood',
    });
  });

  it('captures initial frame and forwards mouse and keyboard input via CDP IPC', async () => {
    render(<BloodCanvasViewport surfaceId="surf-blood-1" url="http://localhost:5173" />);

    await waitFor(() => {
      expect(screen.getByTestId('blood-viewport-frame')).toBeInTheDocument();
    });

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
        })
      );
    });

    fireEvent.keyDown(viewport, { key: 'a', code: 'KeyA' });
    await waitFor(() => {
      expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith('surf-blood-1', {
        kind: 'text',
        text: 'a',
      });
    });

    fireEvent.keyDown(viewport, { key: 'Enter', code: 'Enter' });
    await waitFor(() => {
      expect(ipcMocks.dispatchBloodBrowserInput).toHaveBeenCalledWith(
        'surf-blood-1',
        expect.objectContaining({ kind: 'key', eventType: 'keyDown', key: 'Enter' })
      );
    });
  });
});
