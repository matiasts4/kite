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
  agentEngine: 'blood' as const,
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

describe('BrowserEngineCard (Hybrid Mode)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({ ok: true, status: BASE_STATUS });
    ipcMocks.setBrowserEngineMode.mockImplementation(async (params) => ({
      ok: true,
      closedWebview2Surfaces: params.engineMode === 'disabled' ? 2 : 0,
      status: {
        ...BASE_STATUS,
        engineMode: params.engineMode ?? BASE_STATUS.engineMode,
        agentEngine: params.agentEngine ?? BASE_STATUS.agentEngine,
        activeWebview2Surfaces: params.engineMode === 'disabled' ? 0 : 2,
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
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
      },
    });
    ipcMocks.startBloodBrowserRuntime.mockResolvedValue({
      ok: true,
      status: {
        ...BASE_STATUS,
        bloodInstalled: true,
        bloodRunning: true,
        bloodCdpUrl: 'http://127.0.0.1:19222',
        activeBloodSurfaces: 1,
      },
    });
    ipcMocks.stopBloodBrowserRuntime.mockResolvedValue({
      ok: true,
      status: {
        ...BASE_STATUS,
        bloodInstalled: true,
        bloodRunning: false,
        bloodCdpUrl: null,
        activeBloodSurfaces: 0,
      },
    });
  });

  it('does not offer Blood Browser as a human browser option and closes WebView2 in Off mode', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('WebView2: 2 active');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Hybrid Mode · Blood Setup Required');
    });

    expect(screen.queryByTestId('browser-engine-mode-blood')).toBeNull();
    expect(screen.getByTestId('browser-agent-engine-blood')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('browser-engine-mode-disabled'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'disabled' });
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('WebView2: 0 active');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Browser Off · 0 RAM');
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('Closed 2 WebView2 surface(s)');
    });
  });

  it('installs and auto-starts Blood Agent Runtime while keeping human WebView2 tabs active', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-blood-install-btn')).toHaveTextContent(
        'Install & Start Blood Runtime'
      );
    });

    fireEvent.click(screen.getByTestId('browser-blood-install-btn'));
    await waitFor(() => {
      expect(ipcMocks.installBloodBrowserRuntime).toHaveBeenCalled();
      expect(ipcMocks.startBloodBrowserRuntime).toHaveBeenCalled();
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('SHA-256 verified');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Hybrid Mode · Blood Agents Running'
      );
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('WebView2: 2 active');
      expect(screen.getByTestId('browser-engine-blood-state')).toHaveTextContent('Running');
    });
  });

  it('auto-starts Blood Agent Runtime when switching AI agents from WebView2 back to Blood', async () => {
    ipcMocks.getBrowserEngineStatus.mockResolvedValueOnce({
      ok: true,
      status: { ...BASE_STATUS, agentEngine: 'webview2', bloodInstalled: true, bloodVersion: 'v0.1.14' },
    });
    ipcMocks.setBrowserEngineMode.mockResolvedValueOnce({
      ok: true,
      closedWebview2Surfaces: 0,
      status: {
        ...BASE_STATUS,
        agentEngine: 'blood',
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
        bloodRunning: false,
      },
    });

    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-agent-engine-webview2')).toHaveAttribute('aria-pressed', 'true');
    });

    fireEvent.click(screen.getByTestId('browser-agent-engine-blood'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ agentEngine: 'blood' });
      expect(ipcMocks.startBloodBrowserRuntime).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Hybrid Mode · Blood Agents Running'
      );
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Docker');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('http://127.0.0.1:19222');
    });
  });

  it('surfaces plain-string Tauri startup errors clearly while keeping Blood agent engine selected', async () => {
    ipcMocks.getBrowserEngineStatus.mockResolvedValueOnce({
      ok: true,
      status: { ...BASE_STATUS, agentEngine: 'webview2', bloodInstalled: true, bloodVersion: 'v0.1.14' },
    });
    ipcMocks.setBrowserEngineMode.mockResolvedValueOnce({
      ok: true,
      closedWebview2Surfaces: 0,
      status: {
        ...BASE_STATUS,
        agentEngine: 'blood',
        bloodInstalled: true,
        bloodVersion: 'v0.1.14',
        bloodRunning: false,
      },
    });
    ipcMocks.startBloodBrowserRuntime.mockRejectedValueOnce('Docker daemon is not running');

    render(<BrowserEngineCard />);
    await waitFor(() => expect(ipcMocks.getBrowserEngineStatus).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('browser-agent-engine-blood'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Docker daemon is not running');
      expect(screen.getByTestId('browser-agent-engine-blood')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Hybrid Mode · Blood Agents Ready (Standby)'
      );
    });
  });
});
