import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type {
  MobileUpdateStatus,
  RemoteGatewayStatus,
  RemotePairedDevice,
  RemotePairingSession,
  RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';

const {
  mockGetStatus,
  mockConfigure,
  mockCreatePairing,
  mockListDevices,
  mockRevokeDevice,
  mockGetTailscaleStatus,
  mockConfigureTailscale,
} = vi.hoisted(() => ({
  mockGetStatus: vi.fn(),
  mockConfigure: vi.fn(),
  mockCreatePairing: vi.fn(),
  mockListDevices: vi.fn(),
  mockRevokeDevice: vi.fn(),
  mockGetTailscaleStatus: vi.fn(),
  mockConfigureTailscale: vi.fn(),
}));

vi.mock('../../../lib/ipc/remote', () => ({
  getRemoteGatewayStatus: mockGetStatus,
  configureRemoteGateway: mockConfigure,
  createRemotePairing: mockCreatePairing,
  listRemoteDevices: mockListDevices,
  revokeRemoteDevice: mockRevokeDevice,
  getRemoteTailscaleStatus: mockGetTailscaleStatus,
  configureRemoteTailscale: mockConfigureTailscale,
}));

import { RemoteTab } from './RemoteTab';
import { resetAllSettingsHydrationCachesForTest } from './settingsHydrationCache';

const BASE_STATUS: RemoteGatewayStatus = {
  enabled: false,
  running: false,
  port: 17420,
  bindMode: 'lan',
  autoStart: false,
  hostName: 'WORKSTATION',
  connectedClients: 0,
};

const INITIAL_DEVICES: RemotePairedDevice[] = [
  {
    id: 'dev-1',
    name: 'Pixel 9 Pro',
    platform: 'android',
    createdAtUnixMs: 1_760_000_000_000,
    lastSeenUnixMs: 1_760_001_000_000,
    connected: true,
  },
];

describe('RemoteTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
    resetAllSettingsHydrationCachesForTest();
    mockGetStatus.mockResolvedValue({ ...BASE_STATUS });
    mockListDevices.mockResolvedValue([...INITIAL_DEVICES]);
    mockConfigure.mockImplementation(async (opts) => ({
      ...BASE_STATUS,
      ...opts,
      running: opts.enabled ?? BASE_STATUS.enabled,
    }));
    mockRevokeDevice.mockImplementation(async (deviceId: string) =>
      INITIAL_DEVICES.filter((d) => d.id !== deviceId)
    );
    mockGetTailscaleStatus.mockResolvedValue({
      installed: false,
      cliPath: null,
      backendState: 'NotInstalled',
      running: false,
      ipv4: null,
      dnsName: null,
      magicDnsSuffix: null,
      funnelCapable: false,
      configuredMode: 'off',
      activeMode: 'off',
      httpsUrl: null,
      directIpUrl: null,
      approvalUrl: null,
      lastError: null,
    } satisfies RemoteTailscaleStatus);
    mockConfigureTailscale.mockImplementation(async (mode) => ({
      ...BASE_STATUS,
      tailscaleMode: mode,
    }));
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders gateway status, paired devices, and enables gateway on toggle', async () => {
    const user = userEvent.setup();
    render(<RemoteTab />);

    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    expect(screen.getByText(/Configured port 17420/i)).toBeInTheDocument();
    expect(screen.getByText('Pixel 9 Pro')).toBeInTheDocument();
    expect(screen.getByText('Android')).toBeInTheDocument();

    const toggle = screen.getByRole('switch', { name: 'Enable remote gateway' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    await user.click(toggle);

    await waitFor(() => {
      expect(mockConfigure).toHaveBeenCalledWith({ enabled: true });
    });
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('updates bind mode and port and validates invalid port input', async () => {
    const user = userEvent.setup();
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      enabled: true,
      running: true,
      connectedClients: 2,
    });
    render(<RemoteTab />);

    expect(await screen.findByText(/2 connected clients/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Local only' }));
    const portField = screen.getByLabelText('TCP port');
    fireEvent.change(portField, { target: { value: '18420' } });

    await user.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => {
      expect(mockConfigure).toHaveBeenCalledWith({
        port: 18420,
        bindMode: 'loopback',
        autoStart: false,
      });
    });
    expect(await screen.findByText('Saved')).toBeInTheDocument();

    // Invalid port shows inline alert and does not call IPC
    fireEvent.change(portField, { target: { value: '80' } });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/1024 and 65535/i);
    expect(mockConfigure).toHaveBeenCalledTimes(1);
  });

  it('generates QR pairing SVG, 6-digit code, countdown, and candidate URLs', async () => {
    const user = userEvent.setup();
    const pairingSession: RemotePairingSession = {
      uri: 'kite-remote://pair?v=1&host=192.168.1.42&port=17420&hosts=192.168.1.42,100.64.0.9&code=482910&secret=0123456789abcdef0123456789abcdef&name=WORKSTATION',
      code: '482910',
      secret: '0123456789abcdef0123456789abcdef',
      hostName: 'WORKSTATION',
      primaryHost: '192.168.1.42',
      hosts: ['192.168.1.42', '100.64.0.9'],
      port: 17420,
      candidateUrls: ['http://192.168.1.42:17420', 'http://100.64.0.9:17420'],
      expiresAtUnixMs: Date.now() + 295_000,
    };
    mockCreatePairing.mockResolvedValue(pairingSession);

    render(<RemoteTab />);
    await screen.findByText('Stopped');

    await user.click(screen.getByRole('button', { name: 'Generate QR code' }));

    await waitFor(() => {
      expect(mockConfigure).toHaveBeenCalledWith({ enabled: true });
    });
    expect(await screen.findByText('482910')).toBeInTheDocument();
    const qrSvg = screen.getByRole('img', { name: /Remote pairing QR code/i });
    const pathEl = qrSvg.querySelector('path');
    expect(pathEl).not.toBeNull();
    expect(pathEl?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/);

    expect(screen.getByText(/Expires in 04:\d\d/)).toBeInTheDocument();
    expect(screen.getAllByText('http://192.168.1.42:17420').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('http://100.64.0.9:17420').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('0123456789abcdef0123456789abcdef')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New code' })).toBeInTheDocument();

    const copyWriteSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copyWriteSpy },
    });
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(copyWriteSpy).toHaveBeenCalledWith(pairingSession.uri);
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeInTheDocument();

    // Toggling off the gateway clears the active QR panel
    await user.click(screen.getByRole('switch', { name: 'Enable remote gateway' }));
    await waitFor(() => {
      expect(screen.queryByRole('img', { name: /Remote pairing QR code/i })).not.toBeInTheDocument();
    });
  });

  it('revokes a paired device and updates the list', async () => {
    const user = userEvent.setup();
    render(<RemoteTab />);

    expect(await screen.findByText('Pixel 9 Pro')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revoke Pixel 9 Pro' }));

    await waitFor(() => {
      expect(mockRevokeDevice).toHaveBeenCalledWith('dev-1');
    });
    await waitFor(() => {
      expect(screen.queryByText('Pixel 9 Pro')).not.toBeInTheDocument();
    });
    expect(screen.getByText('No paired devices')).toBeInTheDocument();
  });

  it('displays visible inline error alert when IPC rejects', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const user = userEvent.setup();
    mockGetStatus.mockRejectedValueOnce(new Error('Puerto 17420 ocupado por otro proceso'));

    render(<RemoteTab />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Puerto 17420 ocupado por otro proceso');

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    mockCreatePairing.mockRejectedValueOnce(new Error('El gateway remoto está deshabilitado'));
    await user.click(screen.getByRole('button', { name: 'Generate QR code' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El gateway remoto está deshabilitado'
    );

    warnSpy.mockRestore();
  });

  it('displays published mobile APK metadata and refreshes snapshot on update click', async () => {
    const user = userEvent.setup();
    const publishedUpdate: MobileUpdateStatus = {
      available: true,
      feedDir: 'C:\\Users\\PC\\.kite\\mobile-updates',
      versionName: '1.4.2',
      versionCode: 42,
      filename: 'kite-mobile-v1.4.2.apk',
      sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789fedcba9',
      sizeBytes: 19_293_798,
      releaseNotes: 'Mejoras de reconexión LAN y sincronización de voz.',
      publishedAtUnixMs: 1_760_002_000_000,
      downloadPath: '/mobile/app/latest.apk',
    };
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      enabled: true,
      running: true,
      mobileUpdate: publishedUpdate,
    });

    render(<RemoteTab />);

    const updateSection = await screen.findByRole('region', {
      name: 'Mobile updates (LAN)',
    });
    const scoped = within(updateSection);

    const badge = await scoped.findByText('Published');
    expect(badge).toHaveAttribute('data-tone', 'running');
    expect(scoped.getByText(/v1\.4\.2 \(build 42\)/)).toBeInTheDocument();
    expect(scoped.getByText(/kite-mobile-v1\.4\.2\.apk/)).toBeInTheDocument();
    expect(scoped.getByText(/18\.4 MB/)).toBeInTheDocument();
    expect(scoped.getByText('a1b2c3d4e5f6…edcba9')).toBeInTheDocument();
    expect(
      scoped.getByText('Mejoras de reconexión LAN y sincronización de voz.')
    ).toBeInTheDocument();
    expect(scoped.getByText('/mobile/app/latest.apk')).toBeInTheDocument();
    expect(scoped.getByText('C:\\Users\\PC\\.kite\\mobile-updates')).toBeInTheDocument();

    const copyWriteSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copyWriteSpy },
    });
    const endpointRow = scoped.getByText('/mobile/app/latest.apk').closest('.remote-tab__url-row');
    expect(endpointRow).not.toBeNull();
    await user.click(within(endpointRow as HTMLElement).getByRole('button', { name: 'Copy' }));
    expect(copyWriteSpy).toHaveBeenCalledWith('/mobile/app/latest.apk');

    const callsBeforeRefresh = mockGetStatus.mock.calls.length;
    await user.click(scoped.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => {
      expect(mockGetStatus.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    });
  });

  it('displays empty-feed state and feedDir when mobileUpdate.available is false', async () => {
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      mobileUpdate: {
        available: false,
        feedDir: 'C:\\Users\\PC\\.kite\\mobile-updates',
        versionName: null,
        versionCode: null,
        filename: null,
        sha256: null,
        sizeBytes: null,
        releaseNotes: null,
        publishedAtUnixMs: null,
        downloadPath: '/mobile/app/latest.apk',
      },
    });

    render(<RemoteTab />);

    const updateSection = await screen.findByRole('region', {
      name: 'Mobile updates (LAN)',
    });
    const scoped = within(updateSection);

    const badge = await scoped.findByText('No APK');
    expect(badge).toHaveAttribute('data-tone', 'neutral');
    expect(scoped.getByText(/npm run release:local/)).toBeInTheDocument();
    expect(scoped.getByText('C:\\Users\\PC\\.kite\\mobile-updates')).toBeInTheDocument();
    expect(scoped.queryByText('/mobile/app/latest.apk')).not.toBeInTheDocument();
  });

  it('falls back to No APK state cleanly when mobileUpdate is omitted', async () => {
    render(<RemoteTab />);

    const updateSection = await screen.findByRole('region', {
      name: 'Mobile updates (LAN)',
    });
    const scoped = within(updateSection);

    expect(await scoped.findByText('No APK')).toHaveAttribute('data-tone', 'neutral');
    expect(scoped.queryByText('Local feed folder')).not.toBeInTheDocument();
  });

  it('copies feedDir via clipboard and falls back cleanly when clipboard API is unavailable', async () => {
    const user = userEvent.setup();
    const feedDir = 'C:\\Users\\PC\\.kite\\mobile-updates';
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      mobileUpdate: {
        available: false,
        feedDir,
        versionName: null,
        versionCode: null,
        filename: null,
        sha256: null,
        sizeBytes: null,
        releaseNotes: null,
        publishedAtUnixMs: null,
        downloadPath: '/mobile/app/latest.apk',
      },
    });

    render(<RemoteTab />);

    const updateSection = await screen.findByRole('region', {
      name: 'Mobile updates (LAN)',
    });
    const feedDirNode = await within(updateSection).findByText(feedDir);
    const feedRow = feedDirNode.closest('.remote-tab__url-row');
    expect(feedRow).not.toBeNull();

    const copyWriteSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copyWriteSpy },
    });

    const copyBtn = within(feedRow as HTMLElement).getByRole('button', { name: 'Copy' });
    await user.click(copyBtn);

    expect(copyWriteSpy).toHaveBeenCalledWith(feedDir);
    expect(
      await within(feedRow as HTMLElement).findByRole('button', { name: 'Copied' })
    ).toBeInTheDocument();

    // Also verify clean fallback when navigator.clipboard is unavailable
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    fireEvent.click(within(feedRow as HTMLElement).getByRole('button', { name: 'Copied' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(feedRow as HTMLElement).getByRole('button', { name: 'Copied' })
    ).toBeInTheDocument();
  });

  it('shows Relay disconnected guidance, https://tunnel.kitecode.dev placeholder, and keeps Tailscale collapsed by default', async () => {
    const user = userEvent.setup();
    render(<RemoteTab />);

    const externalSection = await screen.findByRole('region', {
      name: 'External access (kitecode.dev)',
    });
    const scoped = within(externalSection);

    expect(scoped.getByText('No Hub connected')).toHaveAttribute('data-tone', 'neutral');
    expect(scoped.getByText(/https:\/\/tunnel\.kitecode\.dev/)).toBeInTheDocument();
    const publicUrlField = scoped.getByLabelText('Fixed public URL (optional)');
    expect(publicUrlField).toHaveAttribute('placeholder', 'https://tunnel.kitecode.dev');

    const disclosureBtn = scoped.getByRole('button', {
      name: /Advanced: Tailscale \(optional private VPN\)/i,
    });
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'false');
    expect(scoped.getByText('Not installed')).toHaveAttribute('data-tone', 'warning');
    expect(scoped.queryByText('winget install Tailscale.Tailscale')).not.toBeInTheDocument();

    await user.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'true');
    expect(scoped.getByText('winget install Tailscale.Tailscale')).toBeInTheDocument();

    mockGetTailscaleStatus.mockResolvedValueOnce({
      installed: true,
      cliPath: 'C:\\Program Files\\Tailscale\\tailscale.exe',
      backendState: 'NeedsLogin',
      running: false,
      ipv4: null,
      dnsName: null,
      magicDnsSuffix: null,
      funnelCapable: false,
      configuredMode: 'off',
      activeMode: 'off',
      httpsUrl: null,
      directIpUrl: null,
      approvalUrl: null,
      lastError: null,
    });

    await user.click(scoped.getByRole('button', { name: 'Check' }));
    await waitFor(() => {
      expect(mockGetTailscaleStatus).toHaveBeenCalledWith(true);
    });
    expect(await scoped.findByText('Pending login')).toBeInTheDocument();
  });

  it('shows Relay connected state with publicRelayUrl, hub label, active streams, and copy action', async () => {
    const user = userEvent.setup();
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      enabled: true,
      running: true,
      relay: {
        state: 'connected',
        hubNodeId: 'hub-1',
        hubNodeName: 'Kite Hub EU',
        hubBaseUrl: 'https://tunnel.kitecode.dev',
        peerNodeId: 'peer-pc',
        publicRelayUrl: 'https://tunnel.kitecode.dev/r/peer-pc',
        activeStreams: 3,
        lastError: null,
      },
    });

    render(<RemoteTab />);

    const externalSection = await screen.findByRole('region', {
      name: 'External access (kitecode.dev)',
    });
    const scoped = within(externalSection);

    expect(scoped.getByText('Relay active')).toHaveAttribute('data-tone', 'running');
    expect(scoped.getByText('Hub: Kite Hub EU')).toBeInTheDocument();
    expect(scoped.getByText('3 active streams')).toBeInTheDocument();
    expect(scoped.getByText('https://tunnel.kitecode.dev/r/peer-pc')).toBeInTheDocument();

    const copyWriteSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: copyWriteSpy },
    });
    const relayRow = scoped
      .getByText('https://tunnel.kitecode.dev/r/peer-pc')
      .closest('.remote-tab__url-row');
    expect(relayRow).not.toBeNull();
    await user.click(within(relayRow as HTMLElement).getByRole('button', { name: 'Copy' }));
    expect(copyWriteSpy).toHaveBeenCalledWith('https://tunnel.kitecode.dev/r/peer-pc');
    expect(
      await within(relayRow as HTMLElement).findByRole('button', { name: 'Copied' })
    ).toBeInTheDocument();
  });

  it('switches Tailscale mode to Funnel inside Advanced disclosure, renders approvalUrl, and saves/clears publicUrl', async () => {
    const user = userEvent.setup();
    const runningTs: RemoteTailscaleStatus = {
      installed: true,
      cliPath: 'C:\\Program Files\\Tailscale\\tailscale.exe',
      backendState: 'Running',
      running: true,
      ipv4: '100.88.14.9',
      dnsName: 'desktop-kite.tail1234.ts.net',
      magicDnsSuffix: 'tail1234.ts.net',
      funnelCapable: true,
      configuredMode: 'off',
      activeMode: 'off',
      httpsUrl: null,
      directIpUrl: 'http://100.88.14.9:17420',
      approvalUrl: 'https://login.tailscale.com/f/funnel?node=n12345',
      lastError: null,
    };
    mockGetStatus.mockResolvedValue({
      ...BASE_STATUS,
      enabled: true,
      running: true,
      publicUrl: 'https://existing.kitecode.dev',
      tailscaleMode: 'off',
      tailscale: runningTs,
    });
    mockConfigureTailscale.mockResolvedValueOnce({
      ...BASE_STATUS,
      enabled: true,
      running: true,
      tailscaleMode: 'funnel',
      tailscale: {
        ...runningTs,
        configuredMode: 'funnel',
        activeMode: 'funnel',
        httpsUrl: 'https://desktop-kite.tail1234.ts.net',
        approvalUrl: null,
      },
    });

    render(<RemoteTab />);
    const externalSection = await screen.findByRole('region', {
      name: 'External access (kitecode.dev)',
    });
    const scoped = within(externalSection);

    const disclosureBtn = scoped.getByRole('button', {
      name: /Advanced: Tailscale \(optional private VPN\)/i,
    });
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'true');

    expect(await scoped.findByText('Private VPN')).toBeInTheDocument();
    expect(scoped.getByText(/100\.88\.14\.9/)).toBeInTheDocument();
    expect(scoped.getByText(/desktop-kite\.tail1234\.ts\.net/)).toBeInTheDocument();
    expect(
      scoped.getByText('https://login.tailscale.com/f/funnel?node=n12345')
    ).toBeInTheDocument();

    await user.click(scoped.getByRole('button', { name: 'Funnel (public HTTPS)' }));
    await waitFor(() => {
      expect(mockConfigureTailscale).toHaveBeenCalledWith('funnel');
    });
    expect(await scoped.findByText('Public Funnel')).toBeInTheDocument();
    expect(
      scoped.getByText('https://desktop-kite.tail1234.ts.net')
    ).toBeInTheDocument();

    const publicUrlField = scoped.getByLabelText('Fixed public URL (optional)');
    expect(publicUrlField).toHaveValue('https://existing.kitecode.dev');
    fireEvent.change(publicUrlField, {
      target: { value: 'https://custom-tunnel.kitecode.dev' },
    });
    await user.click(scoped.getByRole('button', { name: 'Save URL' }));
    await waitFor(() => {
      expect(mockConfigure).toHaveBeenCalledWith({
        publicUrl: 'https://custom-tunnel.kitecode.dev',
      });
    });

    fireEvent.change(publicUrlField, { target: { value: '' } });
    await user.click(scoped.getByRole('button', { name: 'Save URL' }));
    await waitFor(() => {
      expect(mockConfigure).toHaveBeenCalledWith({ publicUrl: '' });
    });
  });

  it('switches RemoteTab copy live between English and Spanish', async () => {
    render(<RemoteTab />);

    expect(await screen.findByText('Remote Gateway')).toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.getByText('Network settings')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Gateway Remoto')).toBeInTheDocument();
    expect(screen.getByText('Detenido')).toBeInTheDocument();
    expect(screen.getByText('Configuración de red')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Remote Gateway')).toBeInTheDocument();
  });
});
