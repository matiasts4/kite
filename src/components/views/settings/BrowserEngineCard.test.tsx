import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserEngineCard } from './BrowserEngineCard';

const ipcMocks = vi.hoisted(() => ({
  isTauriEnvironment: vi.fn(() => true),
  getBrowserEngineStatus: vi.fn(),
  setBrowserEngineMode: vi.fn(),
  discoverLocalChromeProfiles: vi.fn(),
  connectLocalChromeBrowser: vi.fn(),
  disconnectLocalChromeBrowser: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: ipcMocks.isTauriEnvironment,
    getBrowserEngineStatus: ipcMocks.getBrowserEngineStatus,
    setBrowserEngineMode: ipcMocks.setBrowserEngineMode,
    discoverLocalChromeProfiles: ipcMocks.discoverLocalChromeProfiles,
    connectLocalChromeBrowser: ipcMocks.connectLocalChromeBrowser,
    disconnectLocalChromeBrowser: ipcMocks.disconnectLocalChromeBrowser,
  };
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}));

const BASE_STATUS = {
  engineMode: 'webview2' as const,
  agentEngine: 'built_in_isolated' as const,
  bloodRuntime: { transport: 'auto' as const, binaryPath: null, externalCdpUrl: null, wslDistro: null },
  effectiveTransport: null,
  bloodInstalled: false,
  bloodBinaryPath: null,
  bloodVersion: null,
  bloodRunning: false,
  bloodCdpUrl: null,
  dockerAvailable: false,
  wslDistros: [],
  nativeCdpSupported: false,
  activeWebview2Surfaces: 2,
  activeBloodSurfaces: 0,
  discardedSurfacesCount: 1,
  chromeAttachConnected: false,
  chromeAttachEndpoint: null,
  chromeAttachProfile: null,
  localChrome: { profileDirectory: null, userDataDir: null, cdpPort: null },
  lastError: null,
};

describe('BrowserEngineCard (Dual-Mode Runtime)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({ ok: true, status: BASE_STATUS });
    ipcMocks.discoverLocalChromeProfiles.mockResolvedValue({
      ok: true,
      installations: [
        {
          kind: 'chrome',
          browserName: 'Google Chrome',
          userDataDir: 'C:\\Users\\Dev\\AppData\\Local\\Google\\Chrome\\User Data',
          profiles: [{ directory: 'Default', displayName: 'Personal', isDefault: true }],
        },
      ],
    });
    ipcMocks.connectLocalChromeBrowser.mockResolvedValue({
      ok: true,
      engineStatus: {
        ...BASE_STATUS,
        agentEngine: 'local_chrome',
        chromeAttachConnected: true,
        chromeAttachEndpoint: 'http://127.0.0.1:9222',
        chromeAttachProfile: 'Profile 1',
      },
    });
    ipcMocks.disconnectLocalChromeBrowser.mockResolvedValue({
      ok: true,
      engineStatus: {
        ...BASE_STATUS,
        agentEngine: 'local_chrome',
        chromeAttachConnected: false,
      },
    });
    ipcMocks.setBrowserEngineMode.mockImplementation(async (params) => ({
      ok: true,
      closedWebview2Surfaces: params.engineMode === 'disabled' ? 2 : 0,
      status: {
        ...BASE_STATUS,
        engineMode: params.engineMode ?? BASE_STATUS.engineMode,
        agentEngine: params.agentEngine ?? BASE_STATUS.agentEngine,
        activeWebview2Surfaces: params.engineMode === 'disabled' ? 0 : 2,
        localChrome: {
          ...BASE_STATUS.localChrome,
          ...(params.localChrome ?? {}),
        },
      },
    }));
  });

  it('defaults to Built-in Isolated mode without retired Blood controls and closes tabs in Off mode', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('Live tabs: 2');
      expect(screen.getByTestId('browser-engine-discarded-count')).toHaveTextContent('Discarded: 1');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Built-in Isolated · Active'
      );
    });

    expect(screen.queryByTestId('browser-agent-engine-blood')).toBeNull();
    expect(screen.queryByTestId('browser-blood-install-btn')).toBeNull();
    expect(screen.getByTestId('browser-agent-engine-built_in_isolated')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByTestId('browser-engine-mode-disabled'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'disabled' });
      expect(screen.getByTestId('browser-engine-webview2-count')).toHaveTextContent('Live tabs: 0');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Browser Off · 0 RAM');
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('Closed 2 live surface(s)');
    });
  });

  it('switches cleanly to Local Chrome Profile mode and saves loopback profile settings', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-agent-engine-local_chrome')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('browser-agent-engine-local_chrome'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ agentEngine: 'local_chrome' });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Local Chrome Profile · Standby'
      );
    });

    fireEvent.change(screen.getByTestId('browser-local-chrome-profile-input'), {
      target: { value: 'Profile 1' },
    });
    fireEvent.change(screen.getByTestId('browser-local-chrome-port-input'), {
      target: { value: '9222' },
    });
    fireEvent.click(screen.getByTestId('browser-local-chrome-save-btn'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({
        agentEngine: 'local_chrome',
        localChrome: {
          profileDirectory: 'Profile 1',
          cdpPort: 9222,
        },
      });
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent(
        'Saved Local Chrome profile attach configuration.'
      );
    });

    fireEvent.click(screen.getByTestId('browser-local-chrome-connect-btn'));
    await waitFor(() => {
      expect(ipcMocks.connectLocalChromeBrowser).toHaveBeenCalledWith({
        profileDirectory: 'Profile 1',
        cdpPort: 9222,
        launchIfNeeded: false,
      });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Local Chrome Profile · Connected'
      );
      expect(screen.getByTestId('browser-local-chrome-disconnect-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('browser-local-chrome-disconnect-btn'));
    await waitFor(() => {
      expect(ipcMocks.disconnectLocalChromeBrowser).toHaveBeenCalledWith({ closeOwnedTabs: true });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Local Chrome Profile · Standby'
      );
    });
  });
});
