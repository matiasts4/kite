import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AddProviderModal } from './AddProviderModal';
import { AccountSwitcherModal } from './AccountSwitcherModal';
import { guidedLoginCoordinator } from '../../lib/accounts/guidedLoginCoordinator';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';

vi.mock('../../lib/quota/quotaManager', () => ({
  subscriptionQuotaManager: {
    fetchAll: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../lib/ipc', () => {
  const sampleProfiles = [
    {
      id: 'acc-1',
      provider: 'antigravity',
      label: 'Google Personal',
      email: 'personal@gmail.com',
      isActive: true,
      primaryRemainingPercent: 88,
    },
    {
      id: 'acc-2',
      provider: 'antigravity',
      label: 'Google Work',
      email: 'work@company.com',
      isActive: false,
      primaryRemainingPercent: 40,
    },
  ];

  return {
    listSavedAccounts: vi.fn().mockResolvedValue(sampleProfiles),
    listSavedAccountsFull: vi.fn().mockResolvedValue({
      profiles: sampleProfiles,
      unregisteredLiveSession: null,
    }),
    startAccountLoginFlow: vi.fn().mockResolvedValue({
      success: true,
      flowId: 'flow-modal-1',
      previousEmail: 'personal@gmail.com',
      previousEmailSaved: 'personal@gmail.com',
      engine: 'agy',
      loginArgv: ['C:\\Tools\\agy.exe', 'acp', '--login'],
      loginCommand: 'agy acp --login',
      keyringDeleted: true,
      ideCleared: true,
    }),
    cancelAccountLoginFlow: vi.fn().mockResolvedValue({
      success: true,
      restored: true,
      restoredEmail: 'personal@gmail.com',
    }),
    probeLiveAccountLoginStatus: vi.fn().mockResolvedValue({
      provider: 'agy',
      authenticated: false,
      credentialStatus: 'missing_file',
      email: null,
      hasRefreshToken: false,
      sameAsPrevious: false,
    }),
    prepareNewAccountLogin: vi.fn().mockResolvedValue({
      success: true,
      previousEmailSaved: 'personal@gmail.com',
      loginCommand: 'agy acp --login',
    }),
    switchAccountProfile: vi.fn().mockResolvedValue({
      success: true,
      profile: { id: 'acc-2', label: 'Google Work', isActive: true },
    }),
    saveCurrentAccountProfile: vi.fn().mockResolvedValue({
      success: true,
      profile: { id: 'acc-3', label: 'Google New', isActive: true },
    }),
    deleteAccountProfile: vi.fn().mockResolvedValue({ success: true }),
    getProviderCredentials: vi.fn().mockResolvedValue({ success: true, credentials: [] }),
    saveProviderCredential: vi.fn().mockResolvedValue({ success: true }),
    deleteProviderCredential: vi.fn().mockResolvedValue({ success: true }),
  };
});

describe('AddProviderModal & AccountSwitcherModal (Unified Modals)', () => {
  afterEach(() => {
    resetAppLocaleForTests();
    guidedLoginCoordinator.reset();
  });
  it('renders AddProviderModal with search filter and multi-selection', async () => {
    resetAppLocaleForTests('es');
    const user = userEvent.setup();
    const handleAdd = vi.fn();
    const handleClose = vi.fn();

    render(
      <AddProviderModal
        isOpen={true}
        onClose={handleClose}
        availableProviders={['codex', 'grok', 'cursor']}
        quotas={{}}
        onAdd={handleAdd}
      />
    );

    // Header and search are present
    expect(screen.getByText('Agregar proveedores de IA')).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText(/buscar por nombre, proveedor o modelo/i);
    expect(searchInput).toBeInTheDocument();

    // Provider cards are rendered
    expect(screen.getByText('Codex')).toBeInTheDocument();
    expect(screen.getByText('Grok Build')).toBeInTheDocument();
    expect(screen.getAllByText('Cursor').length).toBeGreaterThanOrEqual(1);

    // Filter by 'grok'
    await user.type(searchInput, 'grok');
    expect(screen.getByText('Grok Build')).toBeInTheDocument();
    expect(screen.queryByText('Codex')).not.toBeInTheDocument();

    // Select Grok Build card
    await user.click(screen.getByText('Grok Build'));

    // Submit button shows 1 selected
    const submitBtn = screen.getByRole('button', { name: /agregar 1 proveedor/i });
    expect(submitBtn).toBeEnabled();

    await user.click(submitBtn);
    expect(handleAdd).toHaveBeenCalledWith(['grok']);
    expect(handleClose).toHaveBeenCalled();
  });

  it('highlights detected sessions and supports "Solo con sesión detectada" in AddProviderModal', async () => {
    resetAppLocaleForTests('es');
    const user = userEvent.setup();
    const handleAdd = vi.fn();
    const handleClose = vi.fn();

    const detectedSessions: any = {
      codex: {
        providerId: 'codex',
        hasSession: true,
        sessionType: 'cli_authenticated',
        statusLabel: 'Sesión CLI detectada',
        statusTone: 'ok',
        email: 'codex@openai.com',
      },
      cursor: {
        providerId: 'cursor',
        hasSession: true,
        sessionType: 'terminal_agent',
        statusLabel: 'Agente en terminal',
        statusTone: 'ok',
        terminalTitle: 'Cursor Agent #1',
      },
      grok: {
        providerId: 'grok',
        hasSession: false,
        sessionType: 'cli_installed',
        statusLabel: 'CLI instalada',
        statusTone: 'warn',
      },
    };

    render(
      <AddProviderModal
        isOpen={true}
        onClose={handleClose}
        availableProviders={['codex', 'grok', 'cursor']}
        quotas={{}}
        detectedSessions={detectedSessions}
        onAdd={handleAdd}
      />
    );

    // Badges and emails are displayed
    expect(screen.getByText('Sesión CLI detectada')).toBeInTheDocument();
    expect(screen.getByText('Agente en terminal')).toBeInTheDocument();
    expect(screen.getByText('CLI instalada')).toBeInTheDocument();
    expect(screen.getByText('codex@openai.com')).toBeInTheDocument();
    expect(screen.getByText('Cursor Agent #1')).toBeInTheDocument();

    // Click "Solo con sesión detectada (2)"
    const detectedBtn = screen.getByRole('button', { name: /solo con sesión detectada/i });
    expect(detectedBtn).toBeInTheDocument();
    await user.click(detectedBtn);

    // Selected count is 2 (codex and cursor)
    const submitBtn = screen.getByRole('button', { name: /agregar 2 proveedores/i });
    expect(submitBtn).toBeEnabled();

    await user.click(submitBtn);
    expect(handleAdd).toHaveBeenCalledWith(expect.arrayContaining(['codex', 'cursor']));
  });

  it('renders AccountSwitcherModal with accounts list, active state and switch action', async () => {
    const user = userEvent.setup();
    const handleClose = vi.fn();
    const handleSwitched = vi.fn();

    render(
      <AccountSwitcherModal
        provider="antigravity"
        providerLabel="Antigravity"
        isOpen={true}
        onClose={handleClose}
        onAccountSwitched={handleSwitched}
      />
    );

    // Header
    expect(screen.getByText('Antigravity Accounts')).toBeInTheDocument();

    // Saved accounts
    expect(await screen.findByText('Google Personal')).toBeInTheDocument();
    expect(screen.getByText('Google Work')).toBeInTheDocument();
    expect(screen.getByText('personal@gmail.com')).toBeInTheDocument();

    // Active badge for personal
    expect(screen.getByText('Active')).toBeInTheDocument();

    // Activate work account
    const activateBtn = screen.getByRole('button', { name: /activate/i });
    await user.click(activateBtn);

    expect(handleSwitched).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Google Work' })
    );
  });

  it('renders unregisteredLiveSession banner and connects new account in AccountSwitcherModal', async () => {
    const { listSavedAccountsFull, startAccountLoginFlow } = await import('../../lib/ipc');
    vi.mocked(listSavedAccountsFull).mockResolvedValueOnce({
      profiles: [
        {
          id: 'acc-1', provider: 'antigravity', label: 'Google Personal', email: 'personal@gmail.com', isActive: false, planName: 'Pro', lastUsedUnixMs: 0, primaryRemainingPercent: 80, primaryResetAt: null, timeUntilResetMs: null,
        },
      ],
      unregisteredLiveSession: {
        provider: 'antigravity',
        email: 'unregistered-live@gmail.com',
      },
    });

    (window as unknown as { __kiteCodeWorkspaceMounted?: boolean }).__kiteCodeWorkspaceMounted = true;
    const spawns: Array<Record<string, unknown>> = [];
    const legacyCmds: unknown[] = [];
    const onSpawn = (e: Event) => spawns.push((e as CustomEvent).detail);
    const onLegacy = (e: Event) => legacyCmds.push((e as CustomEvent).detail);
    window.addEventListener('kite:spawn-agent-terminal', onSpawn);
    window.addEventListener('kite:terminal-command', onLegacy);

    const user = userEvent.setup();
    const handleClose = vi.fn();

    render(
      <AccountSwitcherModal
        provider="antigravity"
        providerLabel="Antigravity"
        isOpen={true}
        onClose={handleClose}
      />
    );

    // Unregistered live session banner is visible
    expect(await screen.findByText('Unsaved active session:')).toBeInTheDocument();
    expect(screen.getByText('unregistered-live@gmail.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save to vault/i })).toBeInTheDocument();

    // Connect new account button starts guided flow and spawns interactive login argv cleanly
    const connectBtn = screen.getByRole('button', { name: /connect new account/i });
    expect(connectBtn).toBeInTheDocument();
    await user.click(connectBtn);
    expect(startAccountLoginFlow).toHaveBeenCalledWith('antigravity', { force: undefined });
    expect(legacyCmds).toHaveLength(0);
    expect(spawns).toHaveLength(1);
    expect(spawns[0]).toMatchObject({
      engine: 'agy',
      argv: ['C:\\Tools\\agy.exe', 'acp', '--login'],
    });
    expect(await screen.findByText(/waiting for sign-in \(agy acp --login\)/i)).toBeInTheDocument();

    window.removeEventListener('kite:spawn-agent-terminal', onSpawn);
    window.removeEventListener('kite:terminal-command', onLegacy);
    delete (window as unknown as { __kiteCodeWorkspaceMounted?: boolean }).__kiteCodeWorkspaceMounted;
  });

  it('switches AddProviderModal and AccountSwitcherModal live between English and Spanish', async () => {
    resetAppLocaleForTests('en');
    render(
      <>
        <AddProviderModal
          isOpen={true}
          onClose={vi.fn()}
          availableProviders={['codex']}
          quotas={{}}
          onAdd={vi.fn()}
        />
        <AccountSwitcherModal
          provider="antigravity"
          providerLabel="Antigravity"
          isOpen={true}
          onClose={vi.fn()}
        />
      </>
    );

    expect(screen.getByText('Add AI providers')).toBeInTheDocument();
    expect(screen.getByText('Antigravity Accounts')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('Agregar proveedores de IA')).toBeInTheDocument();
    expect(screen.getByText('Cuentas de Antigravity')).toBeInTheDocument();
  });
});
