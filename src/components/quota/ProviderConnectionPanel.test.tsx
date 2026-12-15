import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProviderConnectionPanel } from './ProviderConnectionPanel';
import * as connectionMethods from '../../lib/quota/connectionMethods';

vi.mock('../../lib/ipc', () => ({
  saveProviderCredential: vi.fn().mockResolvedValue({ success: true, preview: 'sk-...1234' }),
  deleteProviderCredential: vi.fn().mockResolvedValue({ success: true }),
  getProviderCredentials: vi.fn().mockResolvedValue({ success: true, credentials: [] }),
  isTauriEnvironment: vi.fn().mockReturnValue(false),
}));

vi.mock('../../lib/terminalLinkNav', () => ({
  openExternalLink: vi.fn(),
}));

describe('ProviderConnectionPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders CLI, API Key and Portal tabs for providers that support them', () => {
    render(
      <ProviderConnectionPanel
        providerId="claude"
        detectedSession={{
          providerId: 'claude',
          hasSession: false,
          sessionType: 'none',
          statusLabel: 'No instalado',
          statusTone: 'idle',
        }}
      />
    );

    // Tab buttons
    expect(screen.getByRole('tab', { name: /cli \/ terminal session/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /api key in vault/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /console & links/i })).toBeInTheDocument();

    // Default CLI tab shows the login command
    expect(screen.getByText('claude login')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^copy command$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy & go to terminal/i })).toBeInTheDocument();
  });

  it('allows switching to API Key tab and saving a key into the vault', async () => {
    const user = userEvent.setup();
    const handleChanged = vi.fn();

    render(
      <ProviderConnectionPanel
        providerId="codex"
        detectedSession={{
          providerId: 'codex',
          hasSession: false,
          sessionType: 'none',
          statusLabel: 'Not installed',
          statusTone: 'idle',
        }}
        onCredentialChanged={handleChanged}
      />
    );

    // Switch to API Key tab
    const apiKeyTab = screen.getByRole('tab', { name: /api key in vault/i });
    await user.click(apiKeyTab);

    // Input is visible
    const input = screen.getByPlaceholderText('sk-proj-...');
    expect(input).toBeInTheDocument();

    // Type API key and save
    await user.type(input, 'sk-proj-test-1234567890');
    const saveBtn = screen.getByRole('button', { name: /save key to vault/i });
    expect(saveBtn).toBeEnabled();

    await user.click(saveBtn);

    expect(await screen.findByText(/api key saved and encrypted in your vault/i)).toBeInTheDocument();
    expect(handleChanged).toHaveBeenCalled();
  });

  it('copies command and navigates to terminal when clicking "Copy & go to Terminal"', async () => {
    const user = userEvent.setup();
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');

    render(
      <ProviderConnectionPanel
        providerId="grok"
        detectedSession={{
          providerId: 'grok',
          hasSession: false,
          sessionType: 'none',
          statusLabel: 'Not installed',
          statusTone: 'idle',
        }}
      />
    );

    const termBtn = screen.getByRole('button', { name: /copy & go to terminal/i });
    await user.click(termBtn);

    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'kite:navigate-mode',
        detail: 'code',
      })
    );
  });

  it('switches to portal tab and allows opening the official web console', async () => {
    const user = userEvent.setup();
    const openPortalSpy = vi.spyOn(connectionMethods, 'openProviderPortal');

    render(
      <ProviderConnectionPanel
        providerId="antigravity"
        detectedSession={{
          providerId: 'antigravity',
          hasSession: false,
          sessionType: 'none',
          statusLabel: 'Not installed',
          statusTone: 'idle',
        }}
      />
    );

    const portalTab = screen.getByRole('tab', { name: /console & links/i });
    await user.click(portalTab);

    const portalBtn = screen.getByRole('button', { name: /open google ai studio/i });
    expect(portalBtn).toBeInTheDocument();

    await user.click(portalBtn);
    expect(openPortalSpy).toHaveBeenCalledWith('antigravity');
  });

  it('displays failure error message when an update job fails in CLI tab', async () => {
    const agentUpdatesMod = await import('../../lib/agentUpdates');
    const spy = vi.spyOn(agentUpdatesMod, 'useAgentUpdates').mockReturnValue({
      summary: {
        totalSupported: 1,
        installedCount: 1,
        outdatedCount: 1,
        advisories: {
          antigravity: {
            engine: 'antigravity',
            displayName: 'Antigravity',
            state: 'outdated',
            currentVersion: '1.5.17',
            latestVersion: '1.5.18',
            updateCommand: 'agy update',
            checkedAtUnixMs: Date.now(),
          },
        },
        lastCheckedUnixMs: Date.now(),
      },
      activeJobs: {
        antigravity: {
          jobId: 'job-err-1',
          engine: 'antigravity',
          action: 'update',
          status: 'failed',
          error: 'Could not run agy update',
          startedAtUnixMs: Date.now(),
          finishedAtUnixMs: Date.now(),
        },
      },
      isChecking: false,
      preferences: { autoUpdate: false, disabledEngines: [] },
      autoUpdate: false,
      trackedEngines: ['antigravity'],
      isEngineTracked: () => true,
      isEngineUpdateDetectionEnabled: () => true,
      setAutoUpdate: vi.fn(),
      setEngineUpdateTracking: vi.fn(),
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    });

    render(
      <ProviderConnectionPanel
        providerId="antigravity"
        detectedSession={{
          providerId: 'antigravity',
          hasSession: true,
          sessionType: 'cli_authenticated',
          statusLabel: 'Connected',
          statusTone: 'ok',
        }}
      />
    );

    expect(screen.getByText(/could not run agy update/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry update/i })).toBeInTheDocument();
    // Lifecycle card must not be nested inside the login-command header flex row
    const loginHeading = screen.getByText(/sign-in command/i);
    expect(loginHeading.parentElement?.querySelector('.qt-lifecycle')).toBeNull();
    spy.mockRestore();
  });

  it('displays live lastLine while installing a not_installed CLI in CLI tab', async () => {
    const agentUpdatesMod = await import('../../lib/agentUpdates');
    const spy = vi.spyOn(agentUpdatesMod, 'useAgentUpdates').mockReturnValue({
      summary: {
        totalSupported: 1,
        installedCount: 0,
        outdatedCount: 0,
        advisories: {
          codex: {
            engine: 'codex',
            displayName: 'Codex',
            state: 'not_installed',
            currentVersion: null,
            latestVersion: '0.172.0',
            updateCommand: 'codex update',
            installCommand: 'irm https://chatgpt.com/codex/install.ps1 | iex',
            checkedAtUnixMs: Date.now(),
          },
        },
        lastCheckedUnixMs: Date.now(),
      },
      activeJobs: {
        codex: {
          jobId: 'job-install-codex',
          engine: 'codex',
          action: 'install',
          status: 'running',
          lastLine: 'Extracting codex.exe...',
          startedAtUnixMs: Date.now(),
        },
      },
      isChecking: false,
      preferences: { autoUpdate: false, disabledEngines: [] },
      autoUpdate: false,
      trackedEngines: ['codex'],
      isEngineTracked: () => true,
      isEngineUpdateDetectionEnabled: () => true,
      setAutoUpdate: vi.fn(),
      setEngineUpdateTracking: vi.fn(),
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    });

    render(
      <ProviderConnectionPanel
        providerId="codex"
        detectedSession={{
          providerId: 'codex',
          hasSession: false,
          sessionType: 'none',
          statusLabel: 'Not installed',
          statusTone: 'idle',
        }}
      />,
    );

    expect(screen.getByText(/installing in background/i)).toBeInTheDocument();
    expect(screen.getByText('Extracting codex.exe...')).toBeInTheDocument();
    spy.mockRestore();
  });

  it('renders the per-provider update detection switch and hides update prompts when disabled', async () => {
    const user = userEvent.setup();
    const agentUpdatesMod = await import('../../lib/agentUpdates');
    const setTrackingMock = vi.fn();
    let trackingEnabled = true;

    const spy = vi.spyOn(agentUpdatesMod, 'useAgentUpdates').mockImplementation(() => ({
      summary: {
        totalSupported: 1,
        installedCount: 1,
        outdatedCount: trackingEnabled ? 1 : 0,
        advisories: {
          antigravity: {
            engine: 'antigravity',
            displayName: 'Antigravity',
            state: 'outdated',
            currentVersion: '1.5.17',
            latestVersion: '1.5.18',
            updateCommand: 'agy update',
            checkedAtUnixMs: Date.now(),
          },
        },
        lastCheckedUnixMs: Date.now(),
      },
      activeJobs: {},
      isChecking: false,
      preferences: {
        autoUpdate: false,
        disabledEngines: trackingEnabled ? [] : ['antigravity'],
      },
      autoUpdate: false,
      trackedEngines: trackingEnabled ? ['antigravity'] : [],
      isEngineTracked: () => trackingEnabled,
      isEngineUpdateDetectionEnabled: () => trackingEnabled,
      setAutoUpdate: vi.fn(),
      setEngineUpdateTracking: setTrackingMock,
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    }));

    const { rerender } = render(
      <ProviderConnectionPanel
        providerId="antigravity"
        detectedSession={{
          providerId: 'antigravity',
          hasSession: true,
          sessionType: 'cli_authenticated',
          statusLabel: 'Connected',
          statusTone: 'ok',
        }}
      />,
    );

    const toggle = screen.getByTestId('provider-update-tracking-antigravity');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/update available/i)).toBeInTheDocument();

    await user.click(toggle);
    expect(setTrackingMock).toHaveBeenCalledWith('antigravity', false);

    trackingEnabled = false;
    rerender(
      <ProviderConnectionPanel
        providerId="antigravity"
        detectedSession={{
          providerId: 'antigravity',
          hasSession: true,
          sessionType: 'cli_authenticated',
          statusLabel: 'Connected',
          statusTone: 'ok',
        }}
      />,
    );

    expect(screen.getByTestId('provider-update-tracking-antigravity')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByText(/updates off/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /update to v1\.5\.18/i })).not.toBeInTheDocument();
    expect(screen.getByText(/v1\.5\.17/)).toBeInTheDocument();
    spy.mockRestore();
  });
});
