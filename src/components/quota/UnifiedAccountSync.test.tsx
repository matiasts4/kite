import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAccountVaultStoreForTest } from '../../lib/accounts/accountVaultStore';
import { DEFAULT_QUOTA_PREFERENCES, PROVIDERS, QUOTA_SETUP_VERSION } from '../../lib/quota/types';
import type { SavedAccountProfile } from '../../types';
import { AccountVault } from '../views/settings/AccountVault';
import { QuotasTab } from '../views/settings/QuotasTab';
import { AccountSwitcherModal } from './AccountSwitcherModal';
import { SubscriptionQuotaPopover } from './SubscriptionQuotaPopover';
import { CodePaneHeader } from '../code/CodePaneHeader';
import type { PaneOccupantTerminal } from '../code/types';

vi.mock('../../lib/settingsNav', () => ({
  openSettingsTab: vi.fn(),
  SETTINGS_PROVIDER_STORAGE_KEY: 'kite_settings_provider',
}));

vi.mock('../../lib/agentUpdates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/agentUpdates')>();
  return {
    ...actual,
    useAgentUpdates: () => ({
      summary: null,
      activeJobs: {},
      isChecking: false,
      preferences: { autoUpdate: false, disabledEngines: [] },
      autoUpdate: false,
      trackedEngines: [],
      isEngineTracked: () => false,
      isEngineUpdateDetectionEnabled: () => true,
      setAutoUpdate: vi.fn(),
      setEngineUpdateTracking: vi.fn(),
      refresh: vi.fn(),
      triggerJob: vi.fn(),
    }),
  };
});

let mockProfiles: SavedAccountProfile[] = [];
let mockUnregistered: { provider: string; email: string; planName?: string | null } | null = null;
let mockTelemetry: any = null;
let mockCliEmail = 'personal@kite.local';
let mockAutoSwitchPolicy: any = null;
let mockAutoSwitchStatus: any = null;

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: vi.fn().mockReturnValue(false),
  invokeCommand: vi.fn().mockResolvedValue(null),
  listSavedAccountsFull: vi.fn(async () => ({
    profiles: mockProfiles.map((p) => ({ ...p })),
    unregisteredLiveSession: mockUnregistered ? { ...mockUnregistered } : null,
    authTelemetry: mockTelemetry ? { ...mockTelemetry } : null,
  })),
  switchAccountProfile: vi.fn(async (_provider: string, accountId: string) => {
    const target = mockProfiles.find((p) => p.id === accountId);
    if (!target) return { success: false, code: 'INVALID_TARGET_PROFILE', error: 'Sin perfil' };
    mockProfiles = mockProfiles.map((p) => ({ ...p, isActive: p.id === accountId }));
    mockCliEmail = target.email || mockCliEmail;
    mockTelemetry = { ...(mockTelemetry || { authMode: 'oauth' }), cliEmail: mockCliEmail };
    return {
      success: true,
      profile: { ...target, isActive: true },
      authTelemetry: mockTelemetry,
      terminalsRestarted: 1,
    };
  }),
  saveCurrentAccountProfile: vi.fn(async (_provider: string, label: string) => {
    const existing = mockProfiles.find(
      (p) => p.email?.toLowerCase() === mockCliEmail.toLowerCase()
    );
    const updated: SavedAccountProfile = existing
      ? { ...existing, label, isActive: true }
      : {
          id: `acc-${mockProfiles.length + 1}`,
          provider: 'antigravity',
          label,
          email: mockCliEmail,
          planName: null,
          lastUsedUnixMs: Date.now(),
          primaryRemainingPercent: null,
          primaryResetAt: null,
          timeUntilResetMs: null,
          isActive: true,
          credentialStatus: 'valid',
          hasRefreshToken: true,
        };
    mockProfiles = existing
      ? mockProfiles.map((p) => (p.id === existing.id ? updated : { ...p, isActive: false }))
      : [...mockProfiles.map((p) => ({ ...p, isActive: false })), updated];
    mockUnregistered = null;
    return { success: true, profile: updated };
  }),
  renameAccountProfile: vi.fn(async (_provider: string, accountId: string, label: string) => {
    let updated: SavedAccountProfile | undefined;
    mockProfiles = mockProfiles.map((p) => {
      if (p.id === accountId) {
        updated = { ...p, label };
        return updated;
      }
      return p;
    });
    return { success: true, profile: updated };
  }),
  deleteAccountProfile: vi.fn(async (_provider: string, accountId: string) => {
    mockProfiles = mockProfiles.filter((p) => p.id !== accountId);
    return { success: true };
  }),
  listDetectedCliAccounts: vi.fn(async () => [
    {
      provider: 'antigravity',
      displayName: 'Antigravity',
      authState: 'authenticated',
      accountLabel: mockCliEmail,
      email: mockCliEmail,
      planName: 'Google AI Pro',
    },
  ]),
  listQuotaConnections: vi.fn().mockResolvedValue([]),
  getSubscriptionQuotas: vi.fn(async () => ({
    antigravity: {
      providerId: 'antigravity',
      displayName: 'Antigravity',
      isAvailable: true,
      isAuth: true,
      primaryUsagePercent: 10,
      primaryRemainingPercent: 90,
      primaryResetAt: null,
      timeUntilResetMs: null,
      windows: [
        {
          name: 'Gemini Pro',
          usagePercent: 10,
          remainingFraction: 0.9,
          resetsAt: null,
          timeUntilResetMs: null,
          isExhausted: false,
        },
      ],
      metadata: { email: mockCliEmail, planType: 'Google AI Pro' },
      lastUpdatedMs: Date.now(),
      error: null,
    },
  })),
  listConnections: vi.fn().mockResolvedValue([]),
  closeResidualProviderProcesses: vi.fn().mockResolvedValue({ success: true, closedCount: 0, closedPids: [] }),
  startAccountLoginFlow: vi.fn().mockResolvedValue({ success: false }),
  probeLiveAccountLoginStatus: vi.fn().mockResolvedValue({ completed: false }),
  cancelAccountLoginFlow: vi.fn().mockResolvedValue({ success: true }),
  clearOpenCodeApiKey: vi.fn().mockResolvedValue(true),
  saveOpenCodeApiKey: vi.fn().mockResolvedValue(true),
  getAutoSwitchPolicy: vi.fn(async () => ({
    provider: 'agy',
    policy: { ...mockAutoSwitchPolicy },
    status: { ...mockAutoSwitchStatus },
  })),
  saveAutoSwitchPolicy: vi.fn(async (_provider: string, policy: any) => {
    mockAutoSwitchPolicy = { ...policy };
    if (!policy.enabled) {
      mockAutoSwitchStatus = {
        paused: false,
        pauseReason: null,
        cooldownUntilMs: null,
        recentSwitchCount: 0,
      };
    }
    return {
      success: true,
      provider: 'agy',
      policy: { ...mockAutoSwitchPolicy },
      status: { ...mockAutoSwitchStatus },
    };
  }),
  resumeAutoSwitch: vi.fn(async () => {
    mockAutoSwitchStatus = {
      paused: false,
      pauseReason: null,
      cooldownUntilMs: null,
      recentSwitchCount: 0,
      nextResetAt: null,
      nextResetMs: null,
      lastErrorCode: null,
    };
    return {
      success: true,
      provider: 'agy',
      status: { ...mockAutoSwitchStatus },
    };
  }),
  listPendingAutoSwitches: vi.fn(async () => ({ success: true, confirmations: [] })),
  confirmPendingAutoSwitch: vi.fn(async () => ({ success: true })),
  dismissPendingAutoSwitch: vi.fn(async () => ({ success: true, dismissed: true })),
}));

function resetScenario() {
  resetAccountVaultStoreForTest();
  localStorage.clear();
  localStorage.setItem(
    'kite_quota_preferences',
    JSON.stringify({
      ...DEFAULT_QUOTA_PREFERENCES,
      setupVersion: QUOTA_SETUP_VERSION,
      enabledProviders: [PROVIDERS.ANTIGRAVITY],
    })
  );
  mockCliEmail = 'personal@kite.local';
  mockUnregistered = null;
  mockAutoSwitchPolicy = {
    enabled: false,
    triggerThresholdPercent: 0,
    selectionStrategy: 'highest_quota',
    priorityOrder: [],
    excludedAccountIds: [],
    modelMismatchPolicy: 'confirm_notification',
    busyTerminalsPolicy: 'wait_idle',
    autoContinueChatTurn: true,
    cooldownSeconds: 120,
    maxConsecutiveSwitches: 3,
  };
  mockAutoSwitchStatus = {
    paused: false,
    pauseReason: null,
    cooldownUntilMs: null,
    recentSwitchCount: 0,
    nextResetAt: null,
    nextResetMs: null,
    lastErrorCode: null,
  };
  mockTelemetry = {
    authMode: 'oauth',
    authModeLabel: 'OAuth CLI',
    cliEmail: 'personal@kite.local',
    ideEmail: 'personal@kite.local',
    splitBrainWarning: false,
    hasRefreshToken: true,
  };
  mockProfiles = [
    {
      id: 'acc-1',
      provider: 'antigravity',
      label: 'Personal',
      email: 'personal@kite.local',
      planName: 'Google AI Pro',
      lastUsedUnixMs: 1000,
      isActive: true,
      primaryRemainingPercent: 90,
      primaryResetAt: null,
      timeUntilResetMs: null,
      credentialStatus: 'valid',
      hasRefreshToken: true,
    },
    {
      id: 'acc-2',
      provider: 'antigravity',
      label: 'Work',
      email: 'work@kite.local',
      planName: 'Google AI Ultra',
      lastUsedUnixMs: 500,
      isActive: false,
      primaryRemainingPercent: null,
      primaryResetAt: null,
      timeUntilResetMs: null,
      credentialStatus: 'valid',
      hasRefreshToken: true,
    },
  ];
}

describe('Unified Multi-Account Lifecycle & Cross-Surface Sync (S6.1 & S6.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetScenario();
  });

  it('synchronizes AccountVault, SubscriptionQuotaPopover, QuotasTab, and CodePaneHeader after switching', async () => {
    const user = userEvent.setup();
    const occupant: PaneOccupantTerminal = {
      kind: 'terminal',
      sessionId: 'sess-agy',
      label: 'Orion',
      engine: 'antigravity',
      runtime: { engine: 'antigravity', displayName: 'Antigravity', agentName: 'Orion' },
    };

    render(
      <div>
        <div data-testid="quotas-tab-wrap">
          <QuotasTab />
        </div>
        <SubscriptionQuotaPopover
          allQuotas={{
            antigravity: {
              providerId: 'antigravity',
              displayName: 'Antigravity',
              isAvailable: true,
              isAuth: true,
              primaryUsagePercent: 10,
              primaryRemainingPercent: 90,
              primaryResetAt: null,
              timeUntilResetMs: null,
              windows: [
                {
                  name: 'Gemini Pro',
                  usagePercent: 10,
                  remainingFraction: 0.9,
                  resetsAt: null,
                  timeUntilResetMs: null,
                  isExhausted: false,
                },
              ],
              metadata: { email: 'personal@kite.local', planType: 'Google AI Pro' },
              lastUpdatedMs: Date.now(),
              error: null,
            },
          }}
          selectedProvider="antigravity"
          onSelectProvider={vi.fn()}
          onRefresh={vi.fn()}
          onClose={vi.fn()}
          prefs={{
            ...DEFAULT_QUOTA_PREFERENCES,
            setupVersion: QUOTA_SETUP_VERSION,
            enabledProviders: [PROVIDERS.ANTIGRAVITY],
          }}
        />
        <CodePaneHeader
          nodeId="leaf-1"
          occupant={occupant}
          displayName="Orion"
          workspaceName="Kite"
          canSwap={false}
          isFullscreen={false}
          isMenuOpen={false}
          paneMenuKind={null}
          renamingLeafId={null}
          renameValue=""
          availableEngines={[]}
          onOpenMenu={vi.fn()}
          onCloseMenu={vi.fn()}
          onToggleFullscreen={vi.fn()}
          onClosePane={vi.fn()}
          onSplit={vi.fn()}
          onSwap={vi.fn()}
          onExtractToTab={vi.fn()}
          onEqualize={vi.fn()}
          onStartRename={vi.fn()}
          onChangeRename={vi.fn()}
          onCommitRename={vi.fn()}
          onCancelRename={vi.fn()}
          onLaunchTerminal={vi.fn()}
          onLaunchAgent={vi.fn()}
          onNewTab={vi.fn()}
          onNewSession={vi.fn()}
          onPointerDownHeader={vi.fn()}
          onTerminalCommand={vi.fn()}
        />
      </div>
    );

    const quotasWrap = screen.getByTestId('quotas-tab-wrap');
    const popoverDialog = screen.getByRole('dialog', { name: /AI subscription quotas/i });

    expect(await within(quotasWrap).findByText('Personal')).toBeInTheDocument();
    expect(screen.queryByTestId('pane-account-pill')).toBeNull();
    expect(within(popoverDialog).getAllByText('personal@kite.local').length).toBeGreaterThanOrEqual(1);

    // Inactive card in AccountVault does NOT copy active account's 90% quota
    expect(
      within(quotasWrap).getByText(/Activate this account to check its live quota/i)
    ).toBeInTheDocument();

    // Activate Work account from QuotasTab's AccountVault
    const activateBtn = within(quotasWrap).getByRole('button', { name: /^Activate$/i });
    await user.click(activateBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('pane-account-pill')).toBeNull();
      expect(within(popoverDialog).getAllByText('work@kite.local').length).toBeGreaterThanOrEqual(1);
    });
    expect(within(popoverDialog).queryByText('personal@kite.local')).not.toBeInTheDocument();
    expect(within(quotasWrap).getAllByText('work@kite.local').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('work@kite.local').length).toBeGreaterThanOrEqual(2);
    expect(popoverDialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u);
  });

  it('never flips Activa optimistically, handles CONFIRM_BUSY_TERMINALS & failure cleanly', async () => {
    const user = userEvent.setup();
    const ipc = await import('../../lib/ipc');

    let resolvePendingSwitch!: (val: any) => void;
    vi.mocked(ipc.switchAccountProfile)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePendingSwitch = resolve;
          })
      )
      .mockImplementationOnce(async (_provider: string, accountId: string) => {
        const target = mockProfiles.find((p) => p.id === accountId)!;
        mockProfiles = mockProfiles.map((p) => ({ ...p, isActive: p.id === accountId }));
        return { success: true, profile: { ...target, isActive: true } };
      })
      .mockResolvedValueOnce({
        success: false,
        code: 'INVALID_TARGET_PROFILE',
        error: 'El perfil seleccionado no tiene tokens OAuth válidos.',
      });

    render(<AccountVault />);
    await screen.findByText('Personal');

    const activateBtn = screen.getByRole('button', { name: /^Activate$/i });
    await user.click(activateBtn);

    // While pending: button shows verification label and Active has NOT moved to Work
    expect(screen.getByRole('button', { name: /Switching and verifying/i })).toBeInTheDocument();
    const workCard = screen.getByText('Work').closest('article')!;
    expect(within(workCard).queryByText('Active')).toBeNull();

    // Backend responds with CONFIRM_BUSY_TERMINALS -> custom accessible dialog opens
    resolvePendingSwitch({
      success: false,
      code: 'CONFIRM_BUSY_TERMINALS',
      busySessions: [
        {
          sessionId: 'term-1',
          engine: 'antigravity',
          cwd: '/repo/kite',
          busy: true,
          reasons: ['output_recent'],
          presentationLive: true,
        },
      ],
      managedIdleCount: 1,
      unaffectedTerminalsCount: 2,
    });

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Confirm switch with active sessions/i)).toBeInTheDocument();
    expect(within(dialog).getByText('/repo/kite')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: /Switch anyway/i }));
    await waitFor(() => {
      expect(ipc.switchAccountProfile).toHaveBeenLastCalledWith('antigravity', 'acc-2', {
        force: true,
      });
    });

    // Now Work is active. Attempting to switch back to Personal fails cleanly without moving Active.
    const activatePersonalBtn = await screen.findByRole('button', { name: /^Activate$/i });
    await user.click(activatePersonalBtn);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/tokens OAuth válidos/i);
    expect(within(alert).getByRole('button', { name: /Re-authenticate/i })).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    expect(within(screen.getByText('Work').closest('article')!).getByText('Active')).toBeInTheDocument();
  });

  it('supports inline rename, save overwrite guard, split-brain align button, and custom delete dialog without window.confirm', async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockProfiles[1] = {
      ...mockProfiles[1],
      credentialStatus: 'expired_no_refresh',
      hasRefreshToken: false,
    };
    mockTelemetry = {
      authMode: 'oauth',
      authModeLabel: 'OAuth CLI',
      cliEmail: 'personal@kite.local',
      ideEmail: 'work@kite.local',
      splitBrainWarning: true,
    };

    const ipc = await import('../../lib/ipc');
    render(
      <div>
        <AccountVault />
        <AccountSwitcherModal
          provider="antigravity"
          providerLabel="Antigravity"
          isOpen={false}
          onClose={vi.fn()}
        />
      </div>
    );

    await screen.findByText('Personal');

    // Health & split-brain badges
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('Missing token / Re-authenticate')).toBeInTheDocument();
    expect(screen.getByText('OAuth CLI')).toBeInTheDocument();
    expect(screen.getByText('IDE out of sync')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Align IDE/i })).toBeInTheDocument();

    // Inline rename
    await user.click(screen.getByRole('button', { name: /Rename profile Personal/i }));
    const renameInput = screen.getByLabelText(/New name for Personal/i);
    await user.clear(renameInput);
    await user.type(renameInput, 'Principal');
    await user.click(screen.getByRole('button', { name: /^Save$/i }));
    expect(ipc.renameAccountProfile).toHaveBeenCalledWith('antigravity', 'acc-1', 'Principal');
    expect(await screen.findByText('Principal')).toBeInTheDocument();

    // Save overwrite guard when typing a new label for already-saved email
    const labelInput = screen.getByPlaceholderText(/Account name/i);
    await user.type(labelInput, 'Alias Nuevo');
    await user.click(screen.getByRole('button', { name: /^Save session$/i }));

    const overwriteDialog = await screen.findByRole('dialog');
    expect(overwriteDialog).toHaveTextContent(/This account is already saved as “Principal”/i);
    await user.click(within(overwriteDialog).getByRole('button', { name: /Update credentials/i }));
    expect(ipc.saveCurrentAccountProfile).toHaveBeenCalledWith('antigravity', 'Principal');

    // Custom delete dialog (NEVER calls window.confirm)
    const deleteButtons = screen.getAllByRole('button', { name: /^Delete$/i });
    await user.click(deleteButtons[1]);
    const deleteDialog = await screen.findByRole('dialog');
    expect(within(deleteDialog).getByText(/Delete saved profile/i)).toBeInTheDocument();
    await user.click(within(deleteDialog).getByRole('button', { name: /Delete profile/i }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(ipc.deleteAccountProfile).toHaveBeenCalledWith('antigravity', 'acc-2');
    confirmSpy.mockRestore();
  });

  it('shows "Cerrar procesos Antigravity" only for residual processes (never for open base IDE app) and retries switch', async () => {
    const user = userEvent.setup();
    const ipc = await import('../../lib/ipc');

    mockProfiles = [
      {
        id: 'acc-1',
        provider: 'antigravity',
        label: 'Personal',
        email: 'personal@kite.local',
        planName: 'Google AI Pro',
        lastUsedUnixMs: 2000,
        primaryRemainingPercent: 90,
        primaryResetAt: null,
        timeUntilResetMs: null,
        isActive: true,
        credentialStatus: 'valid',
        hasRefreshToken: true,
      },
      {
        id: 'acc-2',
        provider: 'antigravity',
        label: 'Work',
        email: 'work@kite.local',
        planName: 'Google AI Pro',
        lastUsedUnixMs: 1000,
        primaryRemainingPercent: 100,
        primaryResetAt: null,
        timeUntilResetMs: null,
        isActive: false,
        credentialStatus: 'valid',
        hasRefreshToken: true,
      },
    ];

    const onAccountSwitched = vi.fn();
    render(
      <AccountSwitcherModal
        provider="antigravity"
        providerLabel="Antigravity"
        isOpen={true}
        onClose={vi.fn()}
        onAccountSwitched={onAccountSwitched}
      />
    );

    await screen.findByText('Work');

    // Case 1: Base IDE window is genuinely open -> button MUST NOT appear
    vi.mocked(ipc.switchAccountProfile).mockResolvedValueOnce({
      success: false,
      code: 'PROVIDER_BUSY',
      error: 'Antigravity IDE está abierto en una ventana activa.',
      providerBusyKind: 'base_app_open',
      canCloseProcesses: false,
      residualProcessCount: 0,
    });

    const activateBtn = screen.getByRole('button', { name: /^Activate$/i });
    await user.click(activateBtn);
    expect(await screen.findByText(/Antigravity IDE está abierto/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close Antigravity processes/i })).not.toBeInTheDocument();

    // Case 2: Residual background processes remain -> button appears next to error and retries cleanly
    vi.mocked(ipc.switchAccountProfile)
      .mockResolvedValueOnce({
        success: false,
        code: 'PROVIDER_BUSY',
        error: 'Quedaron 2 procesos secundarios de Antigravity.',
        providerBusyKind: 'residual_only',
        canCloseProcesses: true,
        residualProcessCount: 2,
      })
      .mockResolvedValueOnce({
        success: true,
        profile: { ...mockProfiles[1], isActive: true },
        terminalsRestarted: 1,
      });

    await user.click(screen.getByRole('button', { name: /Retry/i }));
    const closeBtn = await screen.findByRole('button', { name: /Close Antigravity processes/i });
    await user.click(closeBtn);

    expect(ipc.closeResidualProviderProcesses).toHaveBeenCalledWith('antigravity');
    await waitFor(() => {
      expect(screen.getByText(/Sesión cambiada y verificada en «Work»/i)).toBeInTheDocument();
    });
    expect(onAccountSwitched).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc-2', isActive: true }));
  });

  it('supports "Cerrar procesos Antigravity" and parent callbacks in AccountVault and SubscriptionQuotaPopover', async () => {
    const user = userEvent.setup();
    const ipc = await import('../../lib/ipc');

    mockProfiles = [
      {
        id: 'acc-1',
        provider: 'antigravity',
        label: 'Personal',
        email: 'personal@kite.local',
        planName: 'Google AI Pro',
        lastUsedUnixMs: 2000,
        primaryRemainingPercent: 90,
        primaryResetAt: null,
        timeUntilResetMs: null,
        isActive: true,
        credentialStatus: 'valid',
        hasRefreshToken: true,
      },
      {
        id: 'acc-2',
        provider: 'antigravity',
        label: 'Work',
        email: 'work@kite.local',
        planName: 'Google AI Pro',
        lastUsedUnixMs: 1000,
        primaryRemainingPercent: 100,
        primaryResetAt: null,
        timeUntilResetMs: null,
        isActive: false,
        credentialStatus: 'valid',
        hasRefreshToken: true,
      },
    ];

    const onChanged = vi.fn();
    const onRefresh = vi.fn();
    render(
      <>
        <div data-testid="vault-wrap">
          <AccountVault onChanged={onChanged} />
        </div>
        <SubscriptionQuotaPopover
          allQuotas={{
            antigravity: {
              providerId: 'antigravity',
              displayName: 'Antigravity',
              isAvailable: true,
              isAuth: true,
              primaryUsagePercent: 10,
              primaryRemainingPercent: 90,
              primaryResetAt: null,
              timeUntilResetMs: null,
              windows: [],
              metadata: { email: 'personal@kite.local', planType: 'Google AI Pro' },
              lastUpdatedMs: Date.now(),
              error: null,
            },
          }}
          selectedProvider="antigravity"
          onSelectProvider={vi.fn()}
          onRefresh={onRefresh}
          isRefreshing={false}
          onClose={vi.fn()}
          prefs={{
            ...DEFAULT_QUOTA_PREFERENCES,
            setupVersion: QUOTA_SETUP_VERSION,
            enabledProviders: [PROVIDERS.ANTIGRAVITY],
          }}
        />
      </>
    );

    await screen.findAllByText('Work');
    const vaultWrap = screen.getByTestId('vault-wrap');
    const popoverDialog = screen.getByRole('dialog', { name: /AI subscription quotas/i });

    vi.mocked(ipc.switchAccountProfile)
      .mockResolvedValueOnce({
        success: false,
        code: 'PROVIDER_BUSY',
        error: 'Quedaron procesos secundarios de Antigravity.',
        providerBusyKind: 'residual_only',
        canCloseProcesses: true,
        residualProcessCount: 1,
      })
      .mockImplementationOnce(async () => {
        mockProfiles = mockProfiles.map((p) => ({ ...p, isActive: p.id === 'acc-2' }));
        return {
          success: true,
          profile: { ...mockProfiles[1], isActive: true },
          terminalsRestarted: 0,
        };
      });

    // Popover compact switcher: click "Use" -> PROVIDER_BUSY -> "Close Antigravity processes" -> fires onRefresh
    await user.click(within(popoverDialog).getByRole('button', { name: /^Switch account$/i }));
    await user.click(within(popoverDialog).getByRole('button', { name: /^Use$/i }));

    const popCloseBtn = await within(popoverDialog).findByRole('button', {
      name: /Close Antigravity processes/i,
    });
    await user.click(popCloseBtn);

    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalled();
    });

    // AccountVault: switch back to Personal -> PROVIDER_BUSY -> "Close Antigravity processes" -> fires onChanged
    vi.mocked(ipc.switchAccountProfile)
      .mockResolvedValueOnce({
        success: false,
        code: 'PROVIDER_BUSY',
        error: 'Quedaron procesos secundarios de Antigravity.',
        providerBusyKind: 'residual_only',
        canCloseProcesses: true,
        residualProcessCount: 1,
      })
      .mockImplementationOnce(async () => {
        mockProfiles = mockProfiles.map((p) => ({ ...p, isActive: p.id === 'acc-1' }));
        return {
          success: true,
          profile: { ...mockProfiles[0], isActive: true },
          terminalsRestarted: 0,
        };
      });

    await user.click(within(vaultWrap).getByRole('button', { name: /^Activate$/i }));
    const vaultCloseBtn = await within(vaultWrap).findByRole('button', {
      name: /Close Antigravity processes/i,
    });
    await user.click(vaultCloseBtn);

    await waitFor(() => {
      expect(onChanged).toHaveBeenCalled();
    });
  });

  it('synchronizes Auto-Switch policy controls, manual priority, and paused resume banner across AccountVault, AccountSwitcherModal, and SubscriptionQuotaPopover (S5)', async () => {
    const user = userEvent.setup();
    const ipc = await import('../../lib/ipc');
    const { accountVaultStore } = await import('../../lib/accounts/accountVaultStore');

    render(
      <>
        <div data-testid="vault-auto-wrap">
          <AccountVault />
        </div>
        <AccountSwitcherModal
          provider="antigravity"
          providerLabel="Antigravity"
          isOpen={true}
          onClose={vi.fn()}
        />
        <SubscriptionQuotaPopover
          allQuotas={{
            antigravity: {
              providerId: 'antigravity',
              displayName: 'Antigravity',
              isAvailable: true,
              isAuth: true,
              primaryUsagePercent: 10,
              primaryRemainingPercent: 90,
              primaryResetAt: null,
              timeUntilResetMs: null,
              windows: [],
              metadata: { email: 'personal@kite.local', planType: 'Google AI Pro' },
              lastUpdatedMs: Date.now(),
              error: null,
            },
          }}
          selectedProvider="antigravity"
          onSelectProvider={vi.fn()}
          onRefresh={vi.fn()}
          isRefreshing={false}
          onClose={vi.fn()}
          prefs={{
            ...DEFAULT_QUOTA_PREFERENCES,
            setupVersion: QUOTA_SETUP_VERSION,
            enabledProviders: [PROVIDERS.ANTIGRAVITY],
          }}
        />
      </>
    );

    const vaultWrap = screen.getByTestId('vault-auto-wrap');
    const modalDialog = screen.getByRole('dialog', { name: /Antigravity Accounts/i });
    const popoverDialog = screen.getByRole('dialog', { name: /AI subscription quotas/i });

    const vaultSwitch = await within(vaultWrap).findByRole('switch', {
      name: /Auto-switch at 0%/i,
    });
    expect(vaultSwitch).toHaveAttribute('aria-checked', 'false');

    // Enable auto-switch in AccountVault
    await user.click(vaultSwitch);

    await waitFor(() => {
      expect(ipc.saveAutoSwitchPolicy).toHaveBeenCalledWith(
        'antigravity',
        expect.objectContaining({ enabled: true })
      );
    });

    // Both AccountSwitcherModal switch and SubscriptionQuotaPopover badge reflect enabled state
    expect(
      within(modalDialog).getByRole('switch', { name: /Auto-switch at 0%/i })
    ).toHaveAttribute('aria-checked', 'true');
    expect(within(popoverDialog).getByText(/Auto 0%: Active/i)).toBeInTheDocument();

    // Configure strategy, mismatch policy, busy terminals policy, and manual order in AccountVault
    await user.selectOptions(
      within(vaultWrap).getByLabelText(/Selection strategy/i),
      'priority_order'
    );
    await user.selectOptions(
      within(vaultWrap).getByLabelText(/If plan or model changes/i),
      'auto_fallback'
    );
    await user.selectOptions(
      within(vaultWrap).getByLabelText(/Busy terminals/i),
      'ask'
    );

    // Move Work up in manual order and toggle Personal eligibility
    await user.click(within(vaultWrap).getByRole('button', { name: /Move Work priority up/i }));
    await user.click(within(vaultWrap).getByRole('checkbox', { name: /Include Personal/i }));

    await waitFor(() => {
      expect(mockAutoSwitchPolicy.priorityOrder[0]).toBe('acc-2');
      expect(mockAutoSwitchPolicy.excludedAccountIds).toContain('acc-1');
      expect(mockAutoSwitchPolicy.modelMismatchPolicy).toBe('auto_fallback');
      expect(mockAutoSwitchPolicy.busyTerminalsPolicy).toBe('ask');
    });

    // Simulate backend pause status (ALL_ACCOUNTS_EXHAUSTED) -> live banner & Resume button appear across surfaces
    accountVaultStore.applyAutoSwitchStatusEvent('agy', {
      paused: true,
      pauseReason: 'ALL_ACCOUNTS_EXHAUSTED',
      cooldownUntilMs: null,
      recentSwitchCount: 2,
      nextResetAt: '2026-11-15T06:00:00Z',
      nextResetMs: 3600000,
      lastErrorCode: null,
    });

    expect(
      await within(vaultWrap).findByText(/Auto-switch paused: all accounts at 0%/i)
    ).toBeInTheDocument();
    expect(within(popoverDialog).getByText(/Auto 0%: Paused/i)).toBeInTheDocument();

    // Expand compact auto-switch drawer in AccountSwitcherModal & resume from modal
    const modalExpandBtn = within(modalDialog).getByRole('button', { name: /Options/i });
    await user.click(modalExpandBtn);
    const resumeBtn = within(modalDialog).getByRole('button', { name: /^Resume$/i });
    await user.click(resumeBtn);

    await waitFor(() => {
      expect(ipc.resumeAutoSwitch).toHaveBeenCalledWith('antigravity');
    });
    expect(within(popoverDialog).getByText(/Auto 0%: Active/i)).toBeInTheDocument();
  });

  it('shows inline error and success feedback inside the Save session card without duplicating alerts', async () => {
    const user = userEvent.setup();
    const ipc = await import('../../lib/ipc');

    render(<AccountVault />);
    await screen.findByText('Personal');

    const saveBtn = screen.getByRole('button', { name: /Save session/i });
    const saveCard = saveBtn.closest('.qt-save') as HTMLElement;
    expect(saveCard).not.toBeNull();

    const input = within(saveCard).getByRole('textbox');

    vi.mocked(ipc.saveCurrentAccountProfile).mockResolvedValueOnce({
      success: false,
      error: 'No active Antigravity session detected.',
    });

    await user.click(saveBtn);

    expect(
      await within(saveCard).findByText('No active Antigravity session detected.')
    ).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    // Editing the input clears the inline save error immediately.
    await user.type(input, 'New Account');
    await waitFor(() => {
      expect(
        within(saveCard).queryByText('No active Antigravity session detected.')
      ).not.toBeInTheDocument();
    });

    // Save matching the active account label so the overwrite guard does not intercept.
    await user.clear(input);
    await user.type(input, 'Personal');

    vi.mocked(ipc.saveCurrentAccountProfile).mockResolvedValueOnce({
      success: true,
      profile: {
        id: 'acc-1',
        provider: 'agy',
        label: 'Personal',
        email: 'personal@kite.local',
        planName: 'Google AI Pro',
        isActive: true,
        lastUsedUnixMs: Date.now(),
        primaryRemainingPercent: 90,
        primaryResetAt: null,
        timeUntilResetMs: null,
        credentialStatus: 'valid',
        hasRefreshToken: true,
      },
    });

    await user.click(saveBtn);

    expect(
      await within(saveCard).findByText(/Personal/)
    ).toBeInTheDocument();
  });
});
