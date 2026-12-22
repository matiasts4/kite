import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: mockInvoke,
  invokeFlatCommand: mockInvoke,
  isTauriEnvironment: () => true,
}));

import { SubagentsTab, resetSubagentsTabCacheForTest } from './SubagentsTab';
import { SettingsView } from '../SettingsView';
import type { SubagentSettings } from '../../../lib/ipc/chat';

const INITIAL_SNAPSHOT: {
  ok: boolean;
  workspacePath: string;
  settings: SubagentSettings;
  providers: Array<Record<string, any>>;
  roles: Array<Record<string, any>>;
} = {
  ok: true,
  workspacePath: 'C:/repo/kite',
  settings: {
    stack: [
      {
        provider: 'grok',
        model: 'grok-4.7-build-fast',
        effort: 'low',
        enabled: true,
      },
    ],
    defaultDelegation: {
      provider: 'grok',
      model: 'grok-4.7-build-fast',
      effort: 'low',
    },
    defaultOrchestrator: null,
    browserDelegation: null,
    overridePolicy: 'ask',
  },
  providers: [
    {
      provider: 'grok',
      state: 'ready',
      binaryPresent: true,
      signedIn: true,
      supportsModelDiscovery: true,
      modelCount: 2,
      sampleModels: ['grok-4.7-build-fast', 'grok-4.20'],
      inStack: true,
      stackModels: ['grok-4.7-build-fast'],
      isDefaultDelegation: true,
    },
    {
      provider: 'antigravity',
      state: 'ready',
      binaryPresent: true,
      signedIn: true,
      supportsModelDiscovery: true,
      modelCount: 1,
      sampleModels: ['gemini-3-flash'],
      inStack: false,
      stackModels: [],
      isDefaultDelegation: false,
    },
  ],
  roles: [
    {
      slug: 'fast-reviewer',
      scope: 'workspace',
      path: 'C:/repo/kite/.kite/agents/fast-reviewer.md',
      command: 'grok',
      description: 'Fast code review subagent',
      provider: 'grok',
      model: 'grok-4.7-build-fast',
      effort: 'low',
      workspace: 'inherit',
      body: 'Review edge cases cleanly.',
    },
  ],
};

describe('SubagentsTab', () => {
  let state = structuredClone(INITIAL_SNAPSHOT);
  let runtimeSettingsState = {
    fastLaneEnabled: false,
    mcpHttpHubEnabled: true,
    maxHeavyProcesses: 4,
  };
  let legacyMissingRuntimeMetrics = false;
  let workspacesState: Array<{
    id: string;
    displayName: string;
    createdAtUnixMs: number;
    lastOpenedAtUnixMs: number;
    pinned: boolean;
    available: boolean;
  }> = [];
  let workspacePoliciesState: Record<string, { allowRoutineAutoLocalCommitMerge: boolean }> = {};
  let gateDiagnosticsState = {
    asksByLayer: {} as Record<string, number>,
    deniesByLayer: {} as Record<string, number>,
    allowsByLayer: {} as Record<string, number>,
    providerClampsByProvider: {} as Record<string, number>,
  };
  let freeLaneBudgetState = {
    config: { dailyTokens: 200000, dailyMinutes: 30, dailyUsd: 2.0 },
    today: {
      dateUtc: '2026-12-12',
      spentTokens: 12000,
      spentMinutes: 5,
      spentUsd: 0.25,
    },
    remainingTokens: 188000,
    remainingMinutes: 25,
    remainingUsd: 1.75,
    exhausted: false,
  };

  beforeEach(() => {
    resetSubagentsTabCacheForTest();
    localStorage.clear();
    resetAppLocaleForTests();
    state = structuredClone(INITIAL_SNAPSHOT);
    runtimeSettingsState = {
      fastLaneEnabled: false,
      mcpHttpHubEnabled: true,
      maxHeavyProcesses: 4,
    };
    legacyMissingRuntimeMetrics = false;
    workspacesState = [
      {
        id: 'ws-kite',
        displayName: 'Kite Repo',
        createdAtUnixMs: 1700000000000,
        lastOpenedAtUnixMs: 1700000000000,
        pinned: true,
        available: true,
      },
      {
        id: 'ws-client',
        displayName: 'Client Production',
        createdAtUnixMs: 1700000001000,
        lastOpenedAtUnixMs: 1700000001000,
        pinned: false,
        available: true,
      },
    ];
    workspacePoliciesState = {};
    gateDiagnosticsState = {
      asksByLayer: {},
      deniesByLayer: {},
      allowsByLayer: {},
      providerClampsByProvider: {},
    };
    freeLaneBudgetState = {
      config: { dailyTokens: 200000, dailyMinutes: 30, dailyUsd: 2.0 },
      today: {
        dateUtc: '2026-12-12',
        spentTokens: 12000,
        spentMinutes: 5,
        spentUsd: 0.25,
      },
      remainingTokens: 188000,
      remainingMinutes: 25,
      remainingUsd: 1.75,
      exhausted: false,
    };
    mockInvoke.mockReset();
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, any>) => {
      if (cmd === 'get_subagent_settings') {
        return structuredClone(state);
      }
      if (cmd === 'list_chat_provider_models') {
        if (args?.provider === 'antigravity') {
          return {
            provider: 'antigravity',
            catalogState: 'ready',
            models: [
              {
                id: 'gemini-3-flash',
                name: 'Gemini 3 Flash',
                supportsEffort: true,
                defaultEffort: 'medium',
                effortLevels: ['low', 'medium', 'high'],
              },
              {
                id: 'gemini-pro-orchestrator-neon',
                name: 'Orchestrator (Neon)',
                supportsEffort: false,
              },
            ],
          };
        }
        return {
          provider: 'grok',
          catalogState: 'ready',
          models: [
            {
              id: 'grok-4.7-build-fast',
              name: 'Grok 4.7 Build Fast',
              defaultEffort: 'low',
              effortLevels: ['low', 'medium'],
            },
            {
              id: 'grok-4.20',
              name: 'Grok 4.20',
              defaultEffort: 'high',
              effortLevels: ['low', 'medium', 'high'],
            },
          ],
        };
      }
      if (cmd === 'save_subagent_settings') {
        state = {
          ...state,
          settings: structuredClone(args?.settings ?? state.settings),
        };
        const res: Record<string, any> = structuredClone(state);
        if (args?.applyAccessModeToExisting) {
          res.appliedCounts = { agentsUpdated: 5, routinesUpdated: 6, threadsUpdated: 3 };
        }
        return res;
      }
      if (cmd === 'save_subagent_role') {
        const nextRole = {
          ...(args?.role ?? {}),
          path: `C:/repo/kite/.kite/agents/${args?.role?.slug}.md`,
        };
        const rest = state.roles.filter(
          (r) => !(r.slug === nextRole.slug && r.scope === nextRole.scope)
        );
        state = { ...state, roles: [...rest, nextRole] };
        return { ok: true, role: nextRole, roles: structuredClone(state.roles) };
      }
      if (cmd === 'delete_subagent_role') {
        state = {
          ...state,
          roles: state.roles.filter(
            (r) => !(r.slug === args?.slug && r.scope === args?.scope)
          ),
        };
        return { ok: true, roles: structuredClone(state.roles) };
      }
      if (cmd === 'get_runtime_transport_metrics') {
        if (legacyMissingRuntimeMetrics) {
          return undefined;
        }
        return {
          activeMuxDaemons: 1,
          agyAcp: { daemons: 1, sessions: 1 },
          opencode: { servers: 0, leases: 0 },
          grok: { daemons: 0, sessions: 0 },
          mcpHub: { httpRunning: true, port: 43120, requestCount: 0, pooledStdioServers: 1 },
          activeFastLaneSessions: 0,
          governor: {
            heavyActive: 0,
            heavyLimit: runtimeSettingsState.maxHeavyProcesses,
            multiplexedActive: 1,
            multiplexedLimit: 16,
            heavyQueued: 0,
          },
          settings: structuredClone(runtimeSettingsState),
        };
      }
      if (cmd === 'save_runtime_resource_settings') {
        runtimeSettingsState = structuredClone(args?.settings ?? runtimeSettingsState);
        return structuredClone(runtimeSettingsState);
      }
      if (cmd === 'bootstrap') {
        return { workspaces: structuredClone(workspacesState) };
      }
      if (cmd === 'get_workspace_autonomy_policies') {
        return { workspaces: structuredClone(workspacePoliciesState) };
      }
      if (cmd === 'set_workspace_routine_auto_commit') {
        const wsId = String(args?.workspaceId ?? '');
        const enabled = Boolean(args?.enabled);
        if (enabled) {
          workspacePoliciesState[wsId] = { allowRoutineAutoLocalCommitMerge: true };
        } else {
          delete workspacePoliciesState[wsId];
        }
        return { workspaces: structuredClone(workspacePoliciesState) };
      }
      if (cmd === 'get_autonomy_gate_diagnostics') {
        return structuredClone(gateDiagnosticsState);
      }
      if (cmd === 'get_free_lane_budget') {
        return structuredClone(freeLaneBudgetState);
      }
      if (cmd === 'set_free_lane_budget') {
        const req = args?.request ?? args ?? {};
        freeLaneBudgetState = {
          ...freeLaneBudgetState,
          config: {
            dailyTokens: Number(req.dailyTokens ?? freeLaneBudgetState.config.dailyTokens),
            dailyMinutes: Number(req.dailyMinutes ?? freeLaneBudgetState.config.dailyMinutes),
            dailyUsd: Number(req.dailyUsd ?? freeLaneBudgetState.config.dailyUsd),
          },
        };
        return structuredClone(freeLaneBudgetState);
      }
      if (cmd === 'harness_doctor') {
        return {
          ok: true,
          detectedHosts: ['antigravity'],
          ruleBudgets: [],
          checks: [],
        };
      }
      if (cmd === 'harness_plan') {
        return {
          detectedHosts: ['antigravity'],
          targetHosts: ['antigravity'],
          profile: 'balanced',
          replaceExternalMemory: false,
          actions: [],
          ruleBudgets: [],
          createCount: 0,
          updateCount: 0,
          disableCount: 0,
          skipCount: 0,
          hasChanges: false,
          warnings: [],
        };
      }
      if (cmd === 'harness_list_backups') {
        return [];
      }
      if (cmd === 'harness_cutover_preflight') {
        return null;
      }
      return { ok: true };
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('loads stack, override policy, default delegation, and roles, and updates policy/stack', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect((await screen.findAllByText('grok-4.7-build-fast')).length).toBeGreaterThan(0);
    expect(screen.getByText('fast-reviewer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveAttribute('aria-pressed', 'true');

    // Switch renders animated knob element and clears defaultDelegation when disabling active default.
    const toggleBtn = screen.getByRole('switch', { name: 'Toggle grok/grok-4.7-build-fast' });
    expect(toggleBtn.querySelector('.ui-switch__knob')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Strict' }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'save_subagent_settings',
        expect.objectContaining({
          settings: expect.objectContaining({ overridePolicy: 'strict' }),
        })
      );
    });

    await user.click(toggleBtn);
    await waitFor(() => {
      expect(state.settings.stack[0].enabled).toBe(false);
      expect(state.settings.defaultDelegation).toBeNull();
    });

    await user.click(screen.getByRole('button', { name: /Add to stack/i }));
    await waitFor(() => {
      expect(state.settings.stack[0].enabled).toBe(true);
    });

    // When curated stack is non-empty, default delegation options exclude out-of-stack sample models.
    const defaultSelectBtn = screen.getByRole('combobox', { name: 'Default subagent model' });
    await user.click(defaultSelectBtn);
    expect(screen.queryByText(/gemini-3-flash/)).not.toBeInTheDocument();
    await user.click(defaultSelectBtn);
  });

  it('creates and deletes a role profile via IPC', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(await screen.findByText('fast-reviewer')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /New role/i }));
    await user.type(screen.getByLabelText(/Role identifier/i), 'security-auditor');
    await user.type(screen.getByLabelText(/Description/i), 'Checks auth boundaries');
    await user.type(screen.getByLabelText(/System instructions/i), 'Inspect auth flows.');
    await user.click(screen.getByRole('button', { name: /Save role/i }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'save_subagent_role',
        expect.objectContaining({
          role: expect.objectContaining({
            slug: 'security-auditor',
            scope: 'workspace',
            provider: null,
            command: 'auto',
            description: 'Checks auth boundaries',
            body: 'Inspect auth flows.',
          }),
        })
      );
    });
    expect(await screen.findByText('security-auditor')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete role security-auditor' }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'delete_subagent_role',
        expect.objectContaining({ scope: 'workspace', slug: 'security-auditor' })
      );
    });
    await waitFor(() => {
      expect(screen.queryByText('security-auditor')).not.toBeInTheDocument();
    });
  });

  it('exposes the Subagents tab inside SettingsView navigation', async () => {
    const user = userEvent.setup();
    render(<SettingsView isOpen={true} onClose={vi.fn()} />);

    const navBtn = screen.getByRole('button', { name: /Subagents/i });
    await user.click(navBtn);

    expect(await screen.findByText('Delegation policy & default model')).toBeInTheDocument();
    expect(await screen.findByText('fast-reviewer')).toBeInTheDocument();
  });

  it('auto-populates stack and upgrades allow policy to ask when selecting a default lightweight model on an empty stack', async () => {
    const user = userEvent.setup();
    state.settings = {
      stack: [],
      defaultDelegation: null as any,
      overridePolicy: 'allow',
    };
    render(<SubagentsTab />);

    const defaultSelectBtn = await screen.findByRole('combobox', {
      name: 'Default subagent model',
    });
    await user.click(defaultSelectBtn);
    await user.click(screen.getByText(/gemini-3-flash/));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'save_subagent_settings',
        expect.objectContaining({
          settings: expect.objectContaining({
            overridePolicy: 'ask',
            defaultDelegation: expect.objectContaining({
              provider: 'antigravity',
              model: 'gemini-3-flash',
            }),
            stack: [
              expect.objectContaining({
                provider: 'antigravity',
                model: 'gemini-3-flash',
                enabled: true,
              }),
            ],
          }),
        })
      );
    });
  });

  it('toggles Fast Lane, MCP Hub pooling, and updates concurrent heavy process cap via IPC', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(await screen.findByText('Execution engine & resources')).toBeInTheDocument();

    const fastLaneSwitch = screen.getByRole('switch', {
      name: /Native Rust Fast Lane/i,
    });
    const mcpHubSwitch = screen.getByRole('switch', {
      name: /MCP Hub HTTP\/Stdio pool/i,
    });

    expect(fastLaneSwitch).toHaveAttribute('aria-checked', 'false');
    expect(mcpHubSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(fastLaneSwitch);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_runtime_resource_settings', {
        settings: {
          fastLaneEnabled: true,
          mcpHttpHubEnabled: true,
          maxHeavyProcesses: 4,
        },
      });
    });
    expect(fastLaneSwitch).toHaveAttribute('aria-checked', 'true');

    await user.click(mcpHubSwitch);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_runtime_resource_settings', {
        settings: {
          fastLaneEnabled: true,
          mcpHttpHubEnabled: false,
          maxHeavyProcesses: 4,
        },
      });
    });
    expect(mcpHubSwitch).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('button', { name: '8' }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_runtime_resource_settings', {
        settings: {
          fastLaneEnabled: true,
          mcpHttpHubEnabled: false,
          maxHeavyProcesses: 8,
        },
      });
    });
    expect(screen.getByRole('button', { name: '8' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('falls back to safe default runtime resource settings when legacy IPC returns undefined', async () => {
    legacyMissingRuntimeMetrics = true;
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(await screen.findByText('Execution engine & resources')).toBeInTheDocument();
    const fastLaneSwitch = screen.getByRole('switch', {
      name: /Native Rust Fast Lane/i,
    });
    const mcpHubSwitch = screen.getByRole('switch', {
      name: /MCP Hub HTTP\/Stdio pool/i,
    });

    expect(fastLaneSwitch).toHaveAttribute('aria-checked', 'false');
    expect(mcpHubSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: '4' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: '2' }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('save_runtime_resource_settings', {
        settings: {
          fastLaneEnabled: false,
          mcpHttpHubEnabled: true,
          maxHeavyProcesses: 2,
        },
      });
    });
  });

  it('omits effort levels and resets effort to default when a non-effort model is selected', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(await screen.findByText('Delegation policy & default model')).toBeInTheDocument();

    // Select Antigravity provider
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    await user.click(await screen.findByRole('option', { name: /Antigravity/i }));

    // Pick Gemini 3 Flash and choose "high" effort
    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    await user.click(await screen.findByRole('option', { name: 'high' }));
    expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent('Effort: high');

    // Switch to Orchestrator (Neon) which has supportsEffort: false
    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    await user.click(await screen.findByRole('option', { name: /Orchestrator \(Neon\)/i }));

    // Effort must reset to Default and not offer fabricated levels like "high"
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Effort' })).toHaveTextContent(
        'Effort: Default'
      );
    });
    await user.click(screen.getByRole('combobox', { name: 'Effort' }));
    expect(screen.queryByRole('option', { name: 'high' })).not.toBeInTheDocument();
  });

  it('saves defaultOrchestrator independently without modifying curated lightweight stack', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(
      await screen.findByText('Default orchestrator model (Large threads)')
    ).toBeInTheDocument();

    const settingsEvents: Event[] = [];
    const listener = (ev: Event) => settingsEvents.push(ev);
    window.addEventListener('kite:subagent-settings-changed', listener);
    try {
      await user.click(screen.getByRole('combobox', { name: 'Orchestrator provider' }));
      await user.click(await screen.findByRole('option', { name: /Antigravity/i }));

      await user.click(screen.getByRole('combobox', { name: 'Orchestrator model' }));
      await user.click(await screen.findByRole('option', { name: /Orchestrator \(Neon\)/i }));

      await waitFor(() => {
        expect(state.settings.defaultOrchestrator).toEqual({
          provider: 'antigravity',
          model: 'gemini-pro-orchestrator-neon',
          effort: null,
        });
      });
      // Lightweight worker stack & defaultDelegation stay untouched
      expect(state.settings.stack).toHaveLength(1);
      expect(state.settings.stack[0].model).toBe('grok-4.7-build-fast');
      expect(state.settings.defaultDelegation?.model).toBe('grok-4.7-build-fast');
      expect(settingsEvents.length).toBeGreaterThan(0);

      // Switching to Gemini 3 Flash enables Orchestrator effort and saves effort
      await user.click(screen.getByRole('combobox', { name: 'Orchestrator model' }));
      await user.click(await screen.findByRole('option', { name: /Gemini 3 Flash/i }));
      await user.click(screen.getByRole('combobox', { name: 'Orchestrator effort' }));
      await user.click(await screen.findByRole('option', { name: /^high/i }));
      await waitFor(() => {
        expect(state.settings.defaultOrchestrator).toEqual({
          provider: 'antigravity',
          model: 'gemini-3-flash',
          effort: 'high',
        });
      });

      // Selecting Automatic clears defaultOrchestrator cleanly
      await user.click(screen.getByRole('combobox', { name: 'Orchestrator provider' }));
      await user.click(await screen.findByRole('option', { name: /^Automatic/i }));
      await waitFor(() => {
        expect(state.settings.defaultOrchestrator).toBeNull();
      });
    } finally {
      window.removeEventListener('kite:subagent-settings-changed', listener);
    }
  });

  it('saves browserDelegation independently and resets cleanly back to inherit default', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    expect(await screen.findByText('Browser model (--role browser)')).toBeInTheDocument();

    const browserCombo = screen.getByRole('combobox', {
      name: 'Browser model (--role browser)',
    });
    expect(browserCombo).toHaveTextContent(/Inherit/i);

    await user.click(browserCombo);
    const browserList = await screen.findByRole('listbox');
    await user.click(within(browserList).getByText('Grok Build · grok-4.7-build-fast'));

    await waitFor(() => {
      expect(state.settings.browserDelegation).toEqual({
        provider: 'grok',
        model: 'grok-4.7-build-fast',
        effort: 'low',
      });
    });
    expect(state.settings.defaultDelegation?.model).toBe('grok-4.7-build-fast');
    expect(state.settings.defaultOrchestrator).toBeNull();

    await user.click(
      screen.getByRole('combobox', { name: 'Browser model (--role browser)' })
    );
    await user.click(await screen.findByRole('option', { name: /Inherit default subagent/i }));

    await waitFor(() => {
      expect(state.settings.browserDelegation).toBeNull();
    });
  });

  it('switches SubagentsTab and BrowserDelegationRow copy live between English and Spanish', async () => {
    render(<SubagentsTab />);

    expect(await screen.findByText('Delegation policy & default model')).toBeInTheDocument();
    expect(screen.getByText('Browser model (--role browser)')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(await screen.findByText('Política de delegación y modelo predeterminado')).toBeInTheDocument();
    expect(screen.getByText('Modelo para browser (--role browser)')).toBeInTheDocument();
    expect(screen.getByText('Motor de ejecución y recursos')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(await screen.findByText('Delegation policy & default model')).toBeInTheDocument();
  });

  it('persists global default access mode and applies it to existing agents and routines', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    const accessGroup = await screen.findByRole('group', {
      name: 'Default agent & routine access mode',
    });
    expect(within(accessGroup).getByRole('button', { name: 'Full access' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await user.click(within(accessGroup).getByRole('button', { name: 'Accept edits' }));
    await waitFor(() => {
      expect(state.settings.defaultAccessMode).toBe('acceptEdits');
    });

    await user.click(within(accessGroup).getByRole('button', { name: 'Full access' }));
    await waitFor(() => {
      expect(state.settings.defaultAccessMode).toBe('fullAccess');
    });

    await user.click(screen.getByRole('button', { name: 'Apply to all agents & routines' }));
    expect(
      await screen.findByText('Applied to 5 agents, 6 routines, and 3 threads.')
    ).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith(
      'save_subagent_settings',
      expect.objectContaining({
        applyAccessModeToExisting: true,
        settings: expect.objectContaining({ defaultAccessMode: 'fullAccess' }),
      })
    );
  });

  it('lists workspaces defaulted to OFF for routine local commit/merge and toggles opt-in via IPC', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    const kiteToggle = await screen.findByTestId('workspace-auto-commit-toggle-ws-kite');
    const clientToggle = screen.getByTestId('workspace-auto-commit-toggle-ws-client');

    expect(kiteToggle).toHaveAttribute('aria-checked', 'false');
    expect(clientToggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Kite Repo')).toBeInTheDocument();
    expect(screen.getByText('Client Production')).toBeInTheDocument();
    expect(screen.queryByTestId('autonomy-gate-diagnostics')).not.toBeInTheDocument();

    await user.click(kiteToggle);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('set_workspace_routine_auto_commit', {
        workspaceId: 'ws-kite',
        enabled: true,
      });
    });
    expect(kiteToggle).toHaveAttribute('aria-checked', 'true');
    expect(clientToggle).toHaveAttribute('aria-checked', 'false');

    await user.click(kiteToggle);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('set_workspace_routine_auto_commit', {
        workspaceId: 'ws-kite',
        enabled: false,
      });
    });
    expect(kiteToggle).toHaveAttribute('aria-checked', 'false');
  });

  it('displays approval gate diagnostics counters when non-zero asks or provider clamps exist', async () => {
    gateDiagnosticsState = {
      asksByLayer: { provider_clamp: 2, workspace_policy: 1 },
      deniesByLayer: {},
      allowsByLayer: { global_default_mode: 5 },
      providerClampsByProvider: { fx: 2 },
    };
    render(<SubagentsTab />);

    const diag = await screen.findByTestId('autonomy-gate-diagnostics');
    expect(diag).toHaveTextContent('3 asks · 2 provider clamps');
    expect(diag).toHaveTextContent('provider clamp: 2 ask');
    expect(diag).toHaveTextContent('workspace policy: 1 ask');
    expect(diag).toHaveTextContent('fx clamped: 2');
  });

  it('loads and updates the free-lane daily budget in Settings', async () => {
    const user = userEvent.setup();
    render(<SubagentsTab />);

    const summary = await screen.findByTestId('free-lane-budget-summary');
    expect(summary).toHaveTextContent('12,000 / 200,000 tok');
    expect(summary).toHaveTextContent('$0.25 / $2.00');

    const tokensInput = screen.getByLabelText('Daily tokens');
    const minutesInput = screen.getByLabelText('Daily minutes');
    const usdInput = screen.getByLabelText('Daily USD ($)');

    await user.clear(tokensInput);
    await user.type(tokensInput, '120000');
    await user.clear(minutesInput);
    await user.type(minutesInput, '20');
    await user.clear(usdInput);
    await user.type(usdInput, '1.5');

    await user.click(screen.getByRole('button', { name: 'Save Free-Lane Budget' }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('set_free_lane_budget', {
        dailyTokens: 120000,
        dailyMinutes: 20,
        dailyUsd: 1.5,
      });
    });
    expect(await screen.findByText('Free-lane daily budget saved.')).toBeInTheDocument();
  });

  it('renders calm loading copy and disables Section 2 stack controls while initial load is pending', async () => {
    let resolveInitial!: (value: unknown) => void;
    const baseImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, any>) => {
      if (cmd === 'get_subagent_settings' && args?.cachedOnly) {
        return new Promise((resolve) => {
          resolveInitial = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    render(<SubagentsTab />);

    expect(screen.getByText('Loading curated stack…')).toBeInTheDocument();
    expect(screen.queryByText('No models in the curated stack yet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add to stack/i })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Effort' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /New role/i })).toBeDisabled();

    await act(async () => {
      resolveInitial({
        ...structuredClone(INITIAL_SNAPSHOT),
        settings: { ...INITIAL_SNAPSHOT.settings, stack: [], defaultDelegation: null },
      });
    });

    expect(await screen.findByText('No models in the curated stack yet')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /New role/i })).toBeEnabled();
  });

  it('updates providers in Phase 2 background refresh without overwriting user-edited settings', async () => {
    const user = userEvent.setup();
    let resolveRefresh!: (value: unknown) => void;
    const baseImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, any>) => {
      if (cmd === 'get_subagent_settings' && args?.refreshProviders) {
        return new Promise((resolve) => {
          resolveRefresh = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    render(<SubagentsTab />);

    expect(await screen.findByRole('button', { name: 'Strict' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Strict' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Strict' })).toHaveAttribute('aria-pressed', 'true');
    });

    expect(mockInvoke).toHaveBeenCalledWith(
      'get_subagent_settings',
      expect.objectContaining({ refreshProviders: true })
    );

    const staleSettingsWithNewProvider = structuredClone(INITIAL_SNAPSHOT);
    staleSettingsWithNewProvider.settings.overridePolicy = 'ask';
    staleSettingsWithNewProvider.providers.push({
      provider: 'codex',
      state: 'ready',
      binaryPresent: true,
      signedIn: true,
      supportsModelDiscovery: true,
      modelCount: 1,
      sampleModels: ['gpt-5.4'],
      inStack: false,
      stackModels: [],
      isDefaultDelegation: false,
    });

    await act(async () => {
      resolveRefresh(staleSettingsWithNewProvider);
    });

    expect(screen.getByRole('button', { name: 'Strict' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('combobox', { name: 'Provider' }));
    expect(await screen.findByRole('option', { name: /Codex/i })).toBeInTheDocument();
  });

  it('prevents a delayed initial get_subagent_settings response from overwriting a newer saved setting', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SubagentsTab />);
    expect(await screen.findByRole('button', { name: 'Strict' })).toBeEnabled();
    unmount();

    let resolveDelayedInitial!: (value: unknown) => void;
    const baseImpl = mockInvoke.getMockImplementation()!;
    mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, any>) => {
      if (cmd === 'get_subagent_settings' && args?.cachedOnly) {
        return new Promise((resolve) => {
          resolveDelayedInitial = resolve;
        });
      }
      return baseImpl(cmd, args);
    });

    render(<SubagentsTab />);

    const strictBtn = screen.getByRole('button', { name: 'Strict' });
    expect(strictBtn).toBeEnabled();
    await user.click(strictBtn);
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith(
        'save_subagent_settings',
        expect.objectContaining({
          settings: expect.objectContaining({ overridePolicy: 'strict' }),
        })
      );
    });
    expect(strictBtn).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      resolveDelayedInitial(structuredClone(INITIAL_SNAPSHOT));
    });

    expect(screen.getByRole('button', { name: 'Strict' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('defaults stack builder provider to configured defaultDelegation instead of hardcoded grok/grok-4.7', async () => {
    state = {
      ...structuredClone(INITIAL_SNAPSHOT),
      settings: {
        stack: [
          {
            provider: 'antigravity',
            model: 'gemini-3-flash',
            effort: 'high',
            enabled: true,
          },
        ],
        defaultDelegation: {
          provider: 'antigravity',
          model: 'gemini-3-flash',
          effort: 'high',
        },
        defaultOrchestrator: null,
        browserDelegation: null,
        overridePolicy: 'ask',
      },
    };

    render(<SubagentsTab />);

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent(/Antigravity/i);
    });
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/Gemini 3 Flash/i);
    });
    expect(mockInvoke).not.toHaveBeenCalledWith(
      'list_chat_provider_models',
      expect.objectContaining({ provider: 'grok' })
    );
  });
});
