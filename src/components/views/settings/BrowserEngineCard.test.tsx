import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserEngineCard } from './BrowserEngineCard';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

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
  chromeAttachBrowserName: null,
  localChrome: {
    browserKind: null,
    executablePath: null,
    profileDirectory: null,
    userDataDir: null,
    cdpPort: null,
  },
  lastError: null,
};

describe('BrowserEngineCard (Simplified 3-Mode Localized UI)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({ ok: true, status: BASE_STATUS });
    ipcMocks.discoverLocalChromeProfiles.mockResolvedValue({
      ok: true,
      installations: [
        {
          kind: 'edge',
          browserName: 'Microsoft Edge',
          userDataDir: 'C:\\Users\\Dev\\AppData\\Local\\Microsoft\\Edge\\User Data',
          executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          profiles: [{ directory: 'Default', displayName: 'Perfil 1', isDefault: true }],
        },
        {
          kind: 'brave',
          browserName: 'Brave Browser',
          userDataDir: 'C:\\Users\\Dev\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data',
          executablePath: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
          profiles: [{ directory: 'Default', displayName: 'Personal', isDefault: true }],
        },
      ],
    });
    ipcMocks.connectLocalChromeBrowser.mockResolvedValue({
      ok: true,
      chromeStatus: {
        connected: true,
        browserName: 'Brave Browser',
        endpoint: 'http://127.0.0.1:9222',
        profileDirectory: 'Default',
        kiteOwnedTabCount: 0,
      },
      engineStatus: {
        ...BASE_STATUS,
        agentEngine: 'local_chrome',
        chromeAttachConnected: true,
        chromeAttachEndpoint: 'http://127.0.0.1:9222',
        chromeAttachProfile: 'Default',
        chromeAttachBrowserName: 'Brave Browser',
      },
    });
    ipcMocks.disconnectLocalChromeBrowser.mockResolvedValue({
      ok: true,
      engineStatus: {
        ...BASE_STATUS,
        agentEngine: 'local_chrome',
        chromeAttachConnected: false,
        chromeAttachBrowserName: null,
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

  it('renders clean 3-mode selector in Built-in mode and switches cleanly to Off (0 RAM)', async () => {
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Built-in · Active'
      );
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        '2 active tabs · 1 sleeping'
      );
    });

    expect(screen.getByTestId('browser-mode-built_in')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('browser-agent-engine-blood')).toBeNull();

    fireEvent.click(screen.getByTestId('browser-mode-off'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'disabled' });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Browser off · 0 RAM');
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('Closed 2 tab(s)');
    });
  });

  it('supports Spanish UI, picks Brave specifically, connects in 1 click with launchIfNeeded=true, and disconnects', async () => {
    setAppLocale('es');
    render(<BrowserEngineCard />);
    await waitFor(() => {
      expect(screen.getByTestId('browser-mode-external')).toHaveTextContent('Tu navegador');
    });

    fireEvent.click(screen.getByTestId('browser-mode-external'));

    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({
        engineMode: 'webview2',
        agentEngine: 'local_chrome',
      });
      expect(screen.getByTestId('browser-pick-brave')).toHaveTextContent('Brave Browser');
    });

    fireEvent.click(screen.getByTestId('browser-pick-brave'));
    expect(screen.getByTestId('browser-pick-brave')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
      'Brave Browser listo para conectar'
    );

    fireEvent.click(screen.getByTestId('browser-local-chrome-connect-btn'));

    await waitFor(() => {
      expect(ipcMocks.connectLocalChromeBrowser).toHaveBeenCalledWith({
        browserKind: 'brave',
        executablePath: 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
        userDataDir: 'C:\\Users\\Dev\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data',
        profileDirectory: 'Default',
        cdpPort: null,
        launchIfNeeded: true,
      });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Conectado a Brave Browser'
      );
      expect(screen.getByTestId('browser-local-chrome-disconnect-btn')).toHaveTextContent(
        'Desconectar'
      );
    });

    fireEvent.click(screen.getByTestId('browser-local-chrome-disconnect-btn'));
    await waitFor(() => {
      expect(ipcMocks.disconnectLocalChromeBrowser).toHaveBeenCalledWith({ closeOwnedTabs: true });
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        'Brave Browser listo para conectar'
      );
    });
  });
});
