import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QuotasTab } from './QuotasTab';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  ALL_SUPPORTED_PROVIDERS,
  DEFAULT_QUOTA_PREFERENCES,
  PROVIDERS,
  QUOTA_SETUP_VERSION,
} from '../../../lib/quota/types';

const PREFS_STORAGE_KEY = 'kite_quota_preferences';

function seedQuotaPreferences(enabledProviders: string[]) {
  localStorage.setItem(
    PREFS_STORAGE_KEY,
    JSON.stringify({
      ...DEFAULT_QUOTA_PREFERENCES,
      setupVersion: QUOTA_SETUP_VERSION,
      enabledProviders,
    })
  );
}

vi.mock('../../../lib/ipc', () => ({
  listQuotaConnections: vi.fn().mockResolvedValue([]),
  getSubscriptionQuotas: vi.fn().mockResolvedValue({
    antigravity: {
      providerId: 'antigravity',
      displayName: 'Antigravity',
      isAvailable: true,
      isAuth: true,
      primaryUsagePercent: 10,
      primaryRemainingPercent: 90,
      primaryResetAt: '2026-10-25T20:00:00Z',
      timeUntilResetMs: 7200000,
      windows: [
        {
          name: 'Gemini 3.8 Flash',
          usagePercent: 10,
          remainingFraction: 0.9,
          resetsAt: '2026-10-25T20:00:00Z',
          timeUntilResetMs: 7200000,
          isExhausted: false,
        },
      ],
      metadata: { email: 'developer@kite.local', planType: 'Google AI Ultra', planSchema: 2 },
      lastUpdatedMs: Date.now(),
      error: null,
    },
    claude: {
      providerId: 'claude',
      displayName: 'Claude Code',
      isAvailable: true,
      isAuth: true,
      primaryUsagePercent: 25,
      primaryRemainingPercent: 75,
      primaryResetAt: null,
      timeUntilResetMs: null,
      windows: [],
      metadata: {},
      lastUpdatedMs: Date.now(),
      error: null,
    },
  }),
  listSavedAccounts: vi.fn().mockResolvedValue([]),
  listSavedAccountsFull: vi.fn().mockResolvedValue({
    profiles: [],
    unregisteredLiveSession: null,
    authTelemetry: null,
  }),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
  listDetectedCliAccounts: vi.fn().mockResolvedValue([
    {
      provider: 'antigravity',
      displayName: 'Antigravity',
      authState: 'authenticated',
      email: 'developer@kite.local',
      planName: 'Google Cloud AI / Gemini',
      details: 'Sesión OAuth detectada en ~/.gemini/oauth_creds.json',
    },
  ]),
  saveCurrentAccountProfile: vi.fn().mockResolvedValue({ success: true }),
  switchAccountProfile: vi.fn().mockResolvedValue({ success: true }),
  deleteAccountProfile: vi.fn().mockResolvedValue({ success: true }),
  getProviderCredentials: vi.fn().mockResolvedValue({
    success: true,
    credentials: [],
  }),
  saveProviderCredential: vi.fn().mockResolvedValue({ success: true, preview: '••••1234' }),
  deleteProviderCredential: vi.fn().mockResolvedValue({ success: true }),
  saveOpenCodeApiKey: vi.fn().mockResolvedValue(true),
  clearOpenCodeApiKey: vi.fn().mockResolvedValue(true),
  isTauriEnvironment: vi.fn().mockReturnValue(true),
}));

describe('QuotasTab Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetAppLocaleForTests();
    seedQuotaPreferences([PROVIDERS.ANTIGRAVITY, PROVIDERS.CLAUDE]);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders the Providers section at the top, followed by Usage Providers', () => {
    render(<QuotasTab />);

    // Section 1: Providers is at the top
    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings[0]).toHaveTextContent('Providers');

    // Section 2: Usage Providers is below
    expect(headings[1]).toHaveTextContent('Provider limits & usage');

    // Section 3 & 4
    expect(headings[2]).toHaveTextContent('Top bar meter');
    expect(headings[3]).toHaveTextContent('Connected account vault');
  });

  it('displays the connected providers list with "+ Add provider" row at the bottom', () => {
    render(<QuotasTab />);

    // The add provider button row inside the sidebar
    const addTriggers = screen.getAllByRole('button', { name: /add provider/i });
    expect(addTriggers.length).toBeGreaterThanOrEqual(1);

    // Connected providers are shown
    expect(screen.getAllByText('Antigravity').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Claude Code').length).toBeGreaterThanOrEqual(1);
  });

  it('inspects the selected provider details on the right pane', async () => {
    const user = userEvent.setup();
    render(<QuotasTab />);

    // Click on Claude Code to inspect it
    const claudeButtons = screen.getAllByRole('button', { name: /claude code/i });
    await user.click(claudeButtons[0]);

    // Right pane shows actions and details for Claude Code
    expect(screen.getAllByText(/Anthropic/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: /pin to bar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /remove/i })).toBeInTheDocument();
  });

  it('opens AddProviderModal when clicking the add provider button', async () => {
    const user = userEvent.setup();
    render(<QuotasTab />);

    const addBtn = screen.getByRole('button', { name: /\+ add provider/i });
    await user.click(addBtn);

    // AddProviderModal is rendered
    expect(screen.getByText(/Agregar proveedores de IA|Add AI providers/i)).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(/buscar por nombre, proveedor o modelo|search by name, provider, or model/i)
    ).toBeInTheDocument();
  });

  it('displays detected session status and plan details for active CLI providers', async () => {
    render(<QuotasTab />);

    // Antigravity is selected by default; verify live quota plan overrides stale CLI planName
    expect(await screen.findByText(/Sesión CLI detectada|CLI session detected/i)).toBeInTheDocument();
    expect(screen.getByText('Google AI Ultra')).toBeInTheDocument();
    expect(screen.getAllByText('developer@kite.local').length).toBeGreaterThanOrEqual(1);
  });

  it('renders collapsible model sub-windows in usage cards without vertical explosion', async () => {
    const user = userEvent.setup();
    render(<QuotasTab />);

    // Model window toggle is present for Antigravity (which has 1 window in mock)
    const toggleBtn = await screen.findByRole('button', { name: /view model breakdown \(1\)/i });
    expect(toggleBtn).toBeInTheDocument();

    // Model window is collapsed initially
    expect(screen.queryByText('Gemini 3.8 Flash')).not.toBeInTheDocument();

    // Click to expand
    await user.click(toggleBtn);

    // Model window is now visible inside scroll container
    expect(screen.getByText('Gemini 3.8 Flash')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /hide model breakdown/i })).toBeInTheDocument();

    // Click to collapse again
    await user.click(screen.getByRole('button', { name: /hide model breakdown/i }));
    expect(screen.queryByText('Gemini 3.8 Flash')).not.toBeInTheDocument();
  });

  it('prewarms only enabled/configured providers on mount instead of all 12 providers', async () => {
    const ipc = await import('../../../lib/ipc');
    render(<QuotasTab />);

    await waitFor(() => {
      expect(ipc.getSubscriptionQuotas).toHaveBeenCalled();
    });

    const firstCallProviders = vi.mocked(ipc.getSubscriptionQuotas).mock.calls[0]?.[1] as string[];
    expect(firstCallProviders).toEqual([PROVIDERS.ANTIGRAVITY, PROVIDERS.CLAUDE]);
    expect(firstCallProviders.length).toBeLessThan(ALL_SUPPORTED_PROVIDERS.length);
  });

  it('coalesces rapid kite:accounts-changed bursts into a single refresh cycle', async () => {
    const ipc = await import('../../../lib/ipc');
    render(<QuotasTab />);

    await waitFor(() => {
      expect(ipc.listDetectedCliAccounts).toHaveBeenCalledTimes(1);
      expect(ipc.getProviderCredentials).toHaveBeenCalledTimes(1);
    });

    vi.mocked(ipc.listDetectedCliAccounts).mockClear();
    vi.mocked(ipc.getProviderCredentials).mockClear();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('kite:accounts-changed', { detail: { provider: 'antigravity' } }));
      window.dispatchEvent(new CustomEvent('kite:accounts-changed', { detail: { provider: 'claude' } }));
      window.dispatchEvent(new CustomEvent('kite:accounts-changed', { detail: { provider: 'codex' } }));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(ipc.listDetectedCliAccounts).toHaveBeenCalledTimes(1);
      expect(ipc.getProviderCredentials).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps last stored quota visible and shows inline stale notice in QuotasTab after 30 minutes of failed refreshes', async () => {
    const { subscriptionQuotaManager } = await import('../../../lib/quota/quotaManager');
    const ipc = await import('../../../lib/ipc');
    vi.mocked(ipc.getSubscriptionQuotas).mockResolvedValueOnce({
      antigravity: {
        providerId: 'antigravity',
        displayName: 'Antigravity',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 10,
        primaryRemainingPercent: 90,
        primaryResetAt: '2026-10-25T20:00:00Z',
        timeUntilResetMs: 7200000,
        windows: [
          {
            name: 'Gemini 3.8 Flash',
            usagePercent: 10,
            remainingFraction: 0.9,
            resetsAt: '2026-10-25T20:00:00Z',
            timeUntilResetMs: 7200000,
            isExhausted: false,
          },
        ],
        metadata: { email: 'developer@kite.local', planType: 'Google AI Ultra', planSchema: 2 },
        lastUpdatedMs: Date.now() - 45 * 60 * 1000,
        error: null,
      },
    });

    render(<QuotasTab />);

    expect(await screen.findByText('90% available')).toBeInTheDocument();

    act(() => {
      subscriptionQuotaManager.applyExternalQuotas({
        antigravity: {
          providerId: 'antigravity',
          displayName: 'Antigravity',
          isAvailable: false,
          isAuth: false,
          primaryUsagePercent: 0,
          primaryRemainingPercent: 100,
          primaryResetAt: null,
          timeUntilResetMs: null,
          windows: [],
          metadata: {},
          lastUpdatedMs: Date.now(),
          error: 'CLI no respondió',
        },
      });
    });

    expect(screen.getByText('90% available')).toBeInTheDocument();
    expect(screen.getByTestId('quota-stale-notice')).toBeInTheDocument();
  });

  it('switches QuotasTab, AccountVault, and AutoSwitchSettingsPanel copy live between English and Spanish', async () => {
    render(<QuotasTab />);

    expect(await screen.findByText('Providers')).toBeInTheDocument();
    expect(screen.getByText('Top bar meter')).toBeInTheDocument();
    expect(screen.getByText('Connected account vault')).toBeInTheDocument();
    expect(screen.getByText('Auto-switch at 0%')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Proveedores')).toBeInTheDocument();
    expect(screen.getByText('Medidor de la barra superior')).toBeInTheDocument();
    expect(screen.getByText('Bóveda de cuentas conectadas')).toBeInTheDocument();
    expect(screen.getByText('Cambio automático al 0%')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Providers')).toBeInTheDocument();
  });

  it('does not render duplicate legacy OpenCode API form when opencode is selected', async () => {
    seedQuotaPreferences([PROVIDERS.OPENCODE]);
    render(<QuotasTab />);

    expect((await screen.findAllByText('OpenCode')).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText('OpenCode Go API key')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Kite key' })).not.toBeInTheDocument();
  });

  it('surfaces vercel and cloudflare in AddProviderModal and configures them without creating quota cards', async () => {
    const user = userEvent.setup();
    seedQuotaPreferences([PROVIDERS.ANTIGRAVITY]);
    render(<QuotasTab />);

    await user.click(await screen.findByRole('button', { name: /\+ add provider/i }));
    expect(screen.getByText('Vercel AI')).toBeInTheDocument();
    expect(screen.getByText('Cloudflare AI')).toBeInTheDocument();

    await user.click(screen.getByText('Vercel AI'));
    await user.click(screen.getByRole('button', { name: /add 1 provider/i }));

    // Vercel appears in sidebar and can be selected for Vault config, but does not render a quota usage card
    const vercelBtn = await screen.findByRole('button', { name: /^Vercel AI/ });
    await user.click(vercelBtn);
    expect(screen.getByRole('tab', { name: /api key in vault/i })).toBeInTheDocument();
    expect(document.querySelectorAll('.qt-usage-card')).toHaveLength(1);
  });

  it('renders Top bar meter format using standard ui-segmented with SegmentedIndicator', async () => {
    const user = userEvent.setup();
    const { container } = render(<QuotasTab />);

    const group = screen.getByRole('group', { name: /^Format$/i });
    expect(group.tagName.toLowerCase()).toBe('fieldset');
    expect(group).toHaveClass('ui-segmented');
    expect(container.querySelector('.qt-segment--compact')).toBeNull();

    const compactBtn = screen.getByTestId('quotas-display-mode-compact');
    expect(compactBtn).toHaveAttribute('aria-pressed', 'false');
    await user.click(compactBtn);
    expect(compactBtn).toHaveAttribute('aria-pressed', 'true');
    expect(compactBtn.querySelector('.ui-segmented__indicator')).not.toBeNull();
  });
});
