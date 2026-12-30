import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserEngineCard } from './BrowserEngineCard';

const ipcMocks = vi.hoisted(() => ({
  isTauriEnvironment: vi.fn(() => true),
  getBrowserEngineStatus: vi.fn(),
  setBrowserEngineMode: vi.fn(),
  installBloodBrowserRuntime: vi.fn(),
  startBloodBrowserRuntime: vi.fn(),
  stopBloodBrowserRuntime: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: ipcMocks.isTauriEnvironment,
    getBrowserEngineStatus: ipcMocks.getBrowserEngineStatus,
    setBrowserEngineMode: ipcMocks.setBrowserEngineMode,
    installBloodBrowserRuntime: ipcMocks.installBloodBrowserRuntime,
    startBloodBrowserRuntime: ipcMocks.startBloodBrowserRuntime,
    stopBloodBrowserRuntime: ipcMocks.stopBloodBrowserRuntime,
  };
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

const BASE_STATUS = {
  engineMode: 'webview2' as const,
  bloodRuntime: { transport: 'auto' as const, binaryPath: null, externalCdpUrl: null, wslDistro: null },
  effectiveTransport: 'docker' as const,
  bloodInstalled: false,
  bloodBinaryPath: null,
  bloodVersion: null,
  bloodRunning: false,
  bloodCdpUrl: null,
  dockerAvailable: true,
  wslDistros: [],
  nativeCdpSupported: false,
  activeWebview2Surfaces: 2,
  activeBloodSurfaces: 0,
  lastError: null,
};

describe('BrowserEngineCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({ ok: true, status: BASE_STATUS });
    ipcMocks.setBrowserEngineMode.mockImplementation(async (params) => ({
      ok: true,
      closedWebview2Surfaces: params.engineMode && params.engineMode !== 'webview2' ? 2 : 0,
      status: {
        ...BASE_STATUS,
        engineMode: params.engineMode ?? BASE_STATUS.engineMode,
        activeWebview2Surfaces: params.engineMode && params.engineMode !== 'webview2' ? 0 : 2,
        bloodRuntime: {
          ...BASE_STATUS.bloodRuntime,
          ...(params.bloodTransport ? { transport: params.bloodTransport } : {}),
        },
      },
    }));
    ipcMocks.installBloodBrowserRuntime.mockResolvedValue({
      ok: true,
      version: 'v0.1.14',
      status: {
        ...BASE_STATUS,
        engineMode: 'blood',
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
        activeWebview2Surfaces: 0,
      },
    });
    ipcMocks.startBloodBrowserRuntime.mockResolvedValue({
      ok: true,
      status: {
        ...BASE_STATUS,
        engineMode: 'blood',
        bloodInstalled: true,
        bloodRunning: true,
        bloodCdpUrl: 'http://127.0.0.1:19222',
        activeWebview2Surfaces: 0,
      },
    });
    ipcMocks.stopBloodBrowserRuntime.mockResolvedValue({
      ok: true,
      status: {
        ...BASE_STATUS,
        engineMode: 'blood',
        bloodInstalled: true,
        bloodRunning: false,
        bloodCdpUrl: null,
        activeWebview2Surfaces: 0,
      },
    });
  });

  it('switches to disabled mode and reports closed WebView2 surfaces', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('WebView2: 2 active');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('WebView2 · Active');
    });

    fireEvent.click(screen.getByTestId('browser-engine-mode-disabled'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'disabled' });
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('WebView2: 0 active');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Browser Off · 0 RAM');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('No browser processes running.');
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('Closed 2 WebView2 surface(s)');
    });
  });

  it('switches to Blood Browser when not installed, installs and auto-starts runtime to Running', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => expect(ipcMocks.getBrowserEngineStatus).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('browser-engine-mode-blood'));
    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Blood Browser · Setup required');
      expect(screen.getByTestId('browser-blood-install-btn')).toHaveTextContent('Install & Start Blood Browser');
    });

    fireEvent.click(screen.getByTestId('browser-blood-install-btn'));
    await waitFor(() => {
      expect(ipcMocks.installBloodBrowserRuntime).toHaveBeenCalled();
      expect(ipcMocks.startBloodBrowserRuntime).toHaveBeenCalled();
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('SHA-256 verified');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Blood Browser · Running');
      expect(screen.getByTestId('browser-engine-blood-state')).toHaveTextContent('Running');
    });
  });

  it('auto-starts Blood Browser when switching to Blood while already installed', async () => {
    ipcMocks.setBrowserEngineMode.mockResolvedValueOnce({
      ok: true,
      closedWebview2Surfaces: 2,
      status: {
        ...BASE_STATUS,
        engineMode: 'blood',
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
        bloodRunning: false,
        activeWebview2Surfaces: 0,
      },
    });

    render(<BrowserEngineCard />);
    await waitFor(() => expect(ipcMocks.getBrowserEngineStatus).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('browser-engine-mode-blood'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'blood' });
      expect(ipcMocks.startBloodBrowserRuntime).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Blood Browser · Running');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Docker');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('http://127.0.0.1:19222');
    });
  });

  it('surfaces plain-string Tauri startup errors clearly while keeping Blood mode selected', async () => {
    ipcMocks.setBrowserEngineMode.mockResolvedValueOnce({
      ok: true,
      closedWebview2Surfaces: 2,
      status: {
        ...BASE_STATUS,
        engineMode: 'blood',
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
        bloodRunning: false,
        activeWebview2Surfaces: 0,
      },
    });
    ipcMocks.startBloodBrowserRuntime.mockRejectedValueOnce('Docker daemon is not running');

    render(<BrowserEngineCard />);
    await waitFor(() => expect(ipcMocks.getBrowserEngineStatus).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('browser-engine-mode-blood'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Docker daemon is not running');
      expect(screen.getByTestId('browser-engine-mode-blood')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Blood Browser · Ready (Standby)');
    });
  });
});
