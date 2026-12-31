import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BrowserEngineCard } from './BrowserEngineCard';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const ipcMocks = vi.hoisted(() => ({
  isTauriEnvironment: vi.fn(() => true),
  getBrowserEngineStatus: vi.fn(),
  setBrowserEngineMode: vi.fn(),
}));

vi.mock('../../../lib/ipc', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc')>('../../../lib/ipc');
  return {
    ...actual,
    isTauriEnvironment: ipcMocks.isTauriEnvironment,
    getBrowserEngineStatus: ipcMocks.getBrowserEngineStatus,
    setBrowserEngineMode: ipcMocks.setBrowserEngineMode,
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

describe('BrowserEngineCard (Unified Single-Mode Kite Browser)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
    ipcMocks.isTauriEnvironment.mockReturnValue(true);
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({ ok: true, status: BASE_STATUS });
    ipcMocks.setBrowserEngineMode.mockImplementation(async (params) => ({
      ok: true,
      closedWebview2Surfaces: params.engineMode === 'disabled' ? 2 : 0,
      status: {
        ...BASE_STATUS,
        engineMode: params.engineMode ?? BASE_STATUS.engineMode,
        agentEngine: params.agentEngine ?? BASE_STATUS.agentEngine,
        activeWebview2Surfaces: params.engineMode === 'disabled' ? 0 : 0,
        discardedSurfacesCount: 0,
      },
    }));
  });

  it('renders a single unified master toggle with live status and zero legacy multi-engine chrome', async () => {
    render(<BrowserEngineCard />);

    await waitFor(() => {
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Active');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent(
        '2 active tabs · 1 sleeping'
      );
    });

    const masterSwitch = screen.getByTestId('browser-master-switch');
    expect(masterSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByTestId('browser-mode-external')).toBeNull();
    expect(screen.queryByTestId('browser-local-chrome-connect-btn')).toBeNull();
    expect(screen.queryByTestId('browser-agent-engine-blood')).toBeNull();

    // Turn OFF -> closes active tabs and shows 0 RAM status
    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({ engineMode: 'disabled' });
      expect(masterSwitch).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Browser off · 0 RAM');
      expect(screen.getByTestId('browser-engine-feedback')).toHaveTextContent('Closed 2 tab(s)');
    });

    // Turn back ON -> restores unified shared-env Kite Browser
    fireEvent.click(masterSwitch);
    await waitFor(() => {
      expect(ipcMocks.setBrowserEngineMode).toHaveBeenCalledWith({
        engineMode: 'webview2',
        agentEngine: 'built_in_isolated',
      });
      expect(masterSwitch).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Ready · 0 extra RAM');
    });
  });

  it('localizes unified Kite Browser status cleanly in Spanish', async () => {
    setAppLocale('es');
    ipcMocks.getBrowserEngineStatus.mockResolvedValue({
      ok: true,
      status: {
        ...BASE_STATUS,
        activeWebview2Surfaces: 0,
        discardedSurfacesCount: 0,
      },
    });

    render(<BrowserEngineCard />);

    await waitFor(() => {
      expect(screen.getByText('Navegador de Kite')).toBeInTheDocument();
      expect(screen.getByTestId('browser-engine-live-status')).toHaveTextContent('Listo · 0 RAM extra');
    });
  });
});
