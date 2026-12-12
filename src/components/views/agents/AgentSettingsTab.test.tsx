import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { AgentSettingsTab, type AgentSettingsDraft } from './AgentSettingsTab';
import {
  readEffortFromProviderOptions,
  writeEffortIntoProviderOptions,
} from './sections/AgentModelDefaultsSection';
import {
  AgentMcpSection,
  canonicalMcpKey,
  isHashedSessionMcpName,
} from './sections/AgentMcpSection';
import * as pluginHook from '../plugins/usePluginConnections';
import * as ipc from '../../../lib/ipc';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn().mockResolvedValue({}),
}));

describe('AgentSettingsTab - Plugin & MCP Integration', () => {
  const defaultDraft: AgentSettingsDraft = {
    name: 'Research Agent',
    purpose: 'Assists with technical deep dives',
    engine: 'claude',
    memoryBudget: 32000,
    reflectionMode: 'balanced',
    allowAgentScheduling: true,
    allowAgentMessaging: true,
    disabledPluginIds: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests();
    vi.spyOn(ipc, 'invokeCommand').mockResolvedValue({ allServers: [] });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders connected plugins from usePluginConnections in the MCP list', () => {
    vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
      connections: [
        { id: 'github', state: 'connected', account: 'octocat', message: null },
        { id: 'stripe', state: 'connected', account: 'acct_123', message: null },
        { id: 'slack', state: 'disconnected', account: null, message: null },
      ],
      ready: true,
      error: null,
      pending: false,
      action: vi.fn(),
      refresh: vi.fn(),
    });

    const setSettingsDraft = vi.fn();
    const setSettingsDirty = vi.fn();

    render(
      <AgentSettingsTab
        settingsDraft={defaultDraft}
        setSettingsDraft={setSettingsDraft}
        settingsDirty={false}
        setSettingsDirty={setSettingsDirty}
        onSaveSettings={vi.fn()}
        onRevertSettings={vi.fn()}
      />
    );

    // GitHub and Stripe should be rendered as connected plugins in the MCP list with switches
    expect(screen.getByRole('switch', { name: /Enable GitHub for this agent/i })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Enable Stripe for this agent/i })).toBeInTheDocument();

    // Disconnected slack should NOT be shown in the connected plugins list
    expect(screen.queryByRole('switch', { name: /Enable Slack for this agent/i })).not.toBeInTheDocument();

    // The badge shows Kite Plugin
    const pluginBadges = screen.getAllByText('Kite Plugin');
    expect(pluginBadges.length).toBe(2);
  });

  it('allows toggling individual plugins via disabledPluginIds', async () => {
    const user = userEvent.setup();

    vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
      connections: [
        { id: 'github', state: 'connected', account: 'octocat', message: null },
      ],
      ready: true,
      error: null,
      pending: false,
      action: vi.fn(),
      refresh: vi.fn(),
    });

    let currentDraft = { ...defaultDraft, disabledPluginIds: [] as string[] };
    const setSettingsDraft = vi.fn((updater) => {
      currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
    });
    const setSettingsDirty = vi.fn();

    const { rerender } = render(
      <AgentSettingsTab
        settingsDraft={currentDraft}
        setSettingsDraft={setSettingsDraft}
        settingsDirty={false}
        setSettingsDirty={setSettingsDirty}
        onSaveSettings={vi.fn()}
        onRevertSettings={vi.fn()}
      />
    );

    const switchBtn = screen.getByRole('switch', { name: /Enable GitHub for this agent/i });
    expect(switchBtn).toHaveAttribute('aria-checked', 'true');

    // Click to disable GitHub
    await user.click(switchBtn);
    expect(setSettingsDirty).toHaveBeenCalledWith(true);
    expect(setSettingsDraft).toHaveBeenCalled();
    expect(currentDraft.disabledPluginIds).toContain('github');

    // Re-render with updated draft
    rerender(
      <AgentSettingsTab
        settingsDraft={currentDraft}
        setSettingsDraft={setSettingsDraft}
        settingsDirty={true}
        setSettingsDirty={setSettingsDirty}
        onSaveSettings={vi.fn()}
        onRevertSettings={vi.fn()}
      />
    );

    expect(screen.getByRole('switch', { name: /Enable GitHub for this agent/i })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });

  describe('Places Configuration (S4)', () => {
    it('renders "Home only" when placeDisplayNames is empty', () => {
      render(
        <AgentSettingsTab
          settingsDraft={{ ...defaultDraft, placeDisplayNames: [] }}
          setSettingsDraft={vi.fn()}
          settingsDirty={false}
          setSettingsDirty={vi.fn()}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.getByText('Home only')).toBeInTheDocument();
    });

    it('renders existing place chips with remove buttons and allows removing a place', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        placeDisplayNames: ['Backend Repo', 'Docs Folder'],
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      const { rerender } = render(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.getByText('Backend Repo')).toBeInTheDocument();
      expect(screen.getByText('Docs Folder')).toBeInTheDocument();

      const removeBtn = screen.getByRole('button', { name: /Remove Backend Repo/i });
      await user.click(removeBtn);

      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.placeDisplayNames).toEqual(['Docs Folder']);

      rerender(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={true}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.queryByText('Backend Repo')).not.toBeInTheDocument();
      expect(screen.getByText('Docs Folder')).toBeInTheDocument();
    });

    it('allows adding a new place via text input and Add button', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        placeDisplayNames: [],
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      render(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      const input = screen.getByRole('textbox', { name: /Add folder or place name/i });
      await user.type(input, 'Frontend App');

      const addBtn = screen.getByRole('button', { name: /^Add$/i });
      await user.click(addBtn);

      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.placeDisplayNames).toEqual(['Frontend App']);
    });

    it('allows adding a place from available workspaces dropdown', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        placeDisplayNames: [],
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      render(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
          workspaces={[{ id: 'ws-1', displayName: 'Project Kite' } as any]}
        />
      );

      const select = screen.getByRole('combobox', { name: /Add from workspace/i });
      await user.click(select);
      await user.click(await screen.findByRole('option', { name: 'Project Kite' }));

      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.placeDisplayNames).toEqual(['Project Kite']);
    });

    it('renders Primary and Unresolved badges and adds folder via Browse folder picker', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        placeDisplayNames: ['C:\\Repos\\kite', 'UnmappedLabel'],
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();
      vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'pick_agent_place_folder') {
          return 'C:\\Repos\\kite-docs';
        }
        return { allServers: [] };
      });

      render(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
          workspaces={[
            {
              id: 'ws-kite',
              displayName: 'kite',
              path: 'C:\\Repos\\kite',
            } as any,
          ]}
        />
      );

      expect(screen.getByText('Primary')).toBeInTheDocument();
      expect(screen.getByText('Unresolved')).toBeInTheDocument();
      expect(
        screen.getByText(/One or more Places do not match a registered workspace/i)
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /Browse folder for agent Places/i }));
      expect(ipc.invokeCommand).toHaveBeenCalledWith('pick_agent_place_folder');
      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.placeDisplayNames).toEqual([
        'C:\\Repos\\kite',
        'UnmappedLabel',
        'C:\\Repos\\kite-docs',
      ]);
    });

    it('renders Readiness Score (0-100) and 8-pillar checklist via dry_run_agent_eval', async () => {
      const user = userEvent.setup();
      vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'dry_run_agent_eval') {
          return {
            agentId: 'agent-1',
            compiledPromptChars: 1200,
            estimatedPromptTokens: 300,
            totalCases: 2,
            passedCases: 2,
            blockedMutations: 0,
            readinessScore: 88,
            readinessPillars: [
              { id: 'charter', label: 'Purpose & Charter', score: 15, maxScore: 15, passed: true, hint: 'Charter defined' },
              { id: 'engine', label: 'Provider & Model', score: 15, maxScore: 15, passed: true, hint: 'Antigravity ready' },
              { id: 'skills', label: 'Skills Linked', score: 15, maxScore: 15, passed: true, hint: '2 linked skills' },
              { id: 'places', label: 'Places Authorized', score: 15, maxScore: 15, passed: true, hint: '1 workspace place' },
              { id: 'packs', label: 'Knowledge Packs', score: 10, maxScore: 10, passed: true, hint: '1 pack indexed' },
              { id: 'tools', label: 'Tool Guardrails', score: 10, maxScore: 10, passed: true, hint: 'Safe defaults' },
              { id: 'memory', label: 'Memory Notes', score: 8, maxScore: 10, passed: true, hint: 'Notes present' },
              { id: 'eval', label: 'Dry-Run Gate', score: 0, maxScore: 10, passed: false, hint: 'Run weekly audit' },
            ],
            results: [],
          };
        }
        return { allServers: [] };
      });

      render(
        <AgentSettingsTab
          agentId="agent-1"
          settingsDraft={defaultDraft}
          setSettingsDraft={vi.fn()}
          settingsDirty={false}
          setSettingsDirty={vi.fn()}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
          onOpenDryRunEval={vi.fn()}
        />
      );

      expect(await screen.findByText('Readiness Score: 88/100')).toBeInTheDocument();
      expect(screen.getByText('Purpose & Charter')).toBeInTheDocument();
      expect(screen.getByText('Dry-Run Gate')).toBeInTheDocument();
      expect(screen.getByText('Run weekly audit')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Refresh score' }));
      expect(ipc.invokeCommand).toHaveBeenCalledWith('dry_run_agent_eval', {
        agentId: 'agent-1',
        prompts: ['Verify readiness and sources'],
      });
    });

    it('calls onSaveSettings without firing a duplicate update_agent_profile IPC call', async () => {
      const user = userEvent.setup();
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });
      const onSaveSettings = vi.fn().mockResolvedValue(undefined);
      const setSettingsDirty = vi.fn();

      render(
        <AgentSettingsTab
          agentId="agent-1"
          settingsDraft={defaultDraft}
          setSettingsDraft={vi.fn()}
          settingsDirty={true}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={onSaveSettings}
          onRevertSettings={vi.fn()}
        />
      );

      const saveBtn = screen.getByRole('button', { name: /^Save$/i });
      await user.click(saveBtn);

      expect(onSaveSettings).toHaveBeenCalledTimes(1);
      expect(ipc.invokeCommand).not.toHaveBeenCalledWith(
        'update_agent_profile',
        expect.anything()
      );
    });
  });

  describe('Tool Policies, Guardrails & Failover Engines (S2)', () => {
    it('renders per-tool Allow/Ask/Deny matrix and updates toolPolicies, limits, and failoverEngines', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        toolPolicies: { tasks: 'allow', shell: 'ask' },
        maxTurnsPerRun: 15,
        maxDurationSecs: 600,
        failoverEngines: ['codex'],
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      render(
        <AgentSettingsTab
          agentId="agent-1"
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      const tasksGroup = screen.getByRole('group', { name: /Policy for tasks/i });
      expect(tasksGroup).toBeInTheDocument();

      const denyBtn = tasksGroup.querySelector('button:nth-child(3)') as HTMLButtonElement;
      await user.click(denyBtn);
      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.toolPolicies?.tasks).toBe('deny');

      const addFailoverBtn = screen.getByRole('combobox', { name: /Add failover engine/i });
      await user.click(addFailoverBtn);
      const grokOption = await screen.findByRole('option', { name: /Grok/i });
      await user.click(grokOption);
      expect(currentDraft.failoverEngines).toEqual(['codex', 'grok']);

      expect(
        screen.getByText(/Interactive agent chats are not stopped by this timer/i)
      ).toBeInTheDocument();
    });

    it('includes campaign and subagents canonical tool families and updates their policy decisions', async () => {
      const user = userEvent.setup();
      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        toolPolicies: {},
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      const { rerender } = render(
        <AgentSettingsTab
          agentId="agent-1"
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.getByText('Evolution Campaigns')).toBeInTheDocument();
      expect(screen.getByText('Subagents & Delegation')).toBeInTheDocument();

      const campaignGroup = screen.getByRole('group', { name: /Policy for campaign/i });
      const subagentsGroup = screen.getByRole('group', { name: /Policy for subagents/i });
      expect(campaignGroup.querySelector('button:nth-child(1)')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      expect(subagentsGroup.querySelector('button:nth-child(1)')).toHaveAttribute(
        'aria-pressed',
        'true'
      );

      await user.click(campaignGroup.querySelector('button:nth-child(2)') as HTMLButtonElement);
      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.toolPolicies?.campaign).toBe('ask');

      await user.click(subagentsGroup.querySelector('button:nth-child(3)') as HTMLButtonElement);
      expect(currentDraft.toolPolicies?.subagents).toBe('deny');

      rerender(
        <AgentSettingsTab
          agentId="agent-1"
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={true}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(
        screen
          .getByRole('group', { name: /Policy for campaign/i })
          .querySelector('button:nth-child(2)')
      ).toHaveAttribute('aria-pressed', 'true');
      expect(
        screen
          .getByRole('group', { name: /Policy for subagents/i })
          .querySelector('button:nth-child(3)')
      ).toHaveAttribute('aria-pressed', 'true');
    });
  });

  describe('Proactive Posture (S6)', () => {
    it('hydrates posture, handles ArrowLeft/ArrowRight navigation, sends update_agent_profile with syncStarterRoutines, and rolls back on error', async () => {
      const user = userEvent.setup();
      const agentsChangedSpy = vi.fn();
      const routinesChangedSpy = vi.fn();
      window.addEventListener('kite:agents-changed', agentsChangedSpy);
      window.addEventListener('kite:routines-changed', routinesChangedSpy);

      let failNextUpdate = false;
      const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'load_agent_profile') {
          return {
            id: 'agent-1',
            name: 'Research Agent',
            engine: 'claude',
            proactivePosture: 'on_demand',
          };
        }
        if (cmd === 'update_agent_profile') {
          if (failNextUpdate) {
            throw new Error('Failed to persist posture');
          }
          return {};
        }
        return { allServers: [] };
      });

      let currentDraft: AgentSettingsDraft = { ...defaultDraft };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      try {
        const { rerender } = render(
          <AgentSettingsTab
            agentId="agent-1"
            settingsDraft={currentDraft}
            setSettingsDraft={setSettingsDraft}
            settingsDirty={false}
            setSettingsDirty={setSettingsDirty}
            onSaveSettings={vi.fn()}
            onRevertSettings={vi.fn()}
          />
        );

        const group = screen.getByRole('radiogroup', { name: 'Proactive Posture' });
        expect(group).toBeInTheDocument();

        const onDemandRadio = screen.getByTestId('proactive-posture-on_demand');
        const proactiveRadio = screen.getByTestId('proactive-posture-proactive');
        const autonomousRadio = screen.getByTestId('proactive-posture-autonomous');

        expect(onDemandRadio).toHaveAttribute('aria-checked', 'true');
        expect(proactiveRadio).toHaveAttribute('aria-checked', 'false');
        expect(autonomousRadio).toHaveAttribute('aria-checked', 'false');

        // Click Proactive
        await user.click(proactiveRadio);
        expect(invokeSpy).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'proactive',
          syncStarterRoutines: true,
        });
        expect(currentDraft.proactivePosture).toBe('proactive');
        expect(currentDraft.syncStarterRoutines).toBe(true);
        expect(agentsChangedSpy).toHaveBeenCalledTimes(1);
        expect(routinesChangedSpy).toHaveBeenCalledTimes(1);

        rerender(
          <AgentSettingsTab
            agentId="agent-1"
            settingsDraft={currentDraft}
            setSettingsDraft={setSettingsDraft}
            settingsDirty={false}
            setSettingsDirty={setSettingsDirty}
            onSaveSettings={vi.fn()}
            onRevertSettings={vi.fn()}
          />
        );
        expect(proactiveRadio).toHaveAttribute('aria-checked', 'true');

        // ArrowRight from Proactive -> Autonomous
        proactiveRadio.focus();
        await user.keyboard('{ArrowRight}');
        expect(invokeSpy).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'autonomous',
          syncStarterRoutines: true,
        });
        expect(currentDraft.proactivePosture).toBe('autonomous');
        expect(document.activeElement).toBe(autonomousRadio);

        rerender(
          <AgentSettingsTab
            agentId="agent-1"
            settingsDraft={currentDraft}
            setSettingsDraft={setSettingsDraft}
            settingsDirty={false}
            setSettingsDirty={setSettingsDirty}
            onSaveSettings={vi.fn()}
            onRevertSettings={vi.fn()}
          />
        );
        expect(autonomousRadio).toHaveAttribute('aria-checked', 'true');

        // ArrowLeft from Autonomous -> Proactive
        await user.keyboard('{ArrowLeft}');
        expect(invokeSpy).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'proactive',
          syncStarterRoutines: true,
        });
        expect(currentDraft.proactivePosture).toBe('proactive');
        expect(document.activeElement).toBe(proactiveRadio);

        rerender(
          <AgentSettingsTab
            agentId="agent-1"
            settingsDraft={currentDraft}
            setSettingsDraft={setSettingsDraft}
            settingsDirty={false}
            setSettingsDirty={setSettingsDirty}
            onSaveSettings={vi.fn()}
            onRevertSettings={vi.fn()}
          />
        );

        // Error rollback restores previous posture and surfaces alert
        failNextUpdate = true;
        await user.click(onDemandRadio);
        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to persist posture');
        expect(currentDraft.proactivePosture).toBe('proactive');
      } finally {
        window.removeEventListener('kite:agents-changed', agentsChangedSpy);
        window.removeEventListener('kite:routines-changed', routinesChangedSpy);
      }
    });

    it('marks draft dirty with proactivePosture and syncStarterRoutines when agentId is not resolved yet', async () => {
      const user = userEvent.setup();
      const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'list_agent_profiles') return [];
        return { allServers: [] };
      });

      let currentDraft: AgentSettingsDraft = { ...defaultDraft, proactivePosture: 'on_demand' };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      render(
        <AgentSettingsTab
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      await user.click(screen.getByTestId('proactive-posture-autonomous'));
      expect(currentDraft.proactivePosture).toBe('autonomous');
      expect(currentDraft.syncStarterRoutines).toBe(true);
      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(invokeSpy).not.toHaveBeenCalledWith('update_agent_profile', expect.anything());
    });
  });

  describe('Canonical MCP Deduplication & Filtering (S7)', () => {
    it('normalizes canonical MCP keys and detects hashed session cache names', () => {
      expect(canonicalMcpKey('  mcp:antigravity:supabase_mcp  ')).toBe('supabase_mcp');
      expect(canonicalMcpKey('mcp:kite:kite-tasks')).toBe('kite-tasks');
      expect(canonicalMcpKey('kite-dispatch_kite-dispatch')).toBe('kite-dispatch');
      expect(canonicalMcpKey('mcp:antigravity:kite-dispatch_kite-dispatch')).toBe('kite-dispatch');
      expect(canonicalMcpKey('gentle-ai-engram_engram')).toBe('gentle-ai-engram_engram');

      expect(isHashedSessionMcpName('kite-dispatch_3619f333')).toBe(true);
      expect(isHashedSessionMcpName('gentle-ai-engram_engram_5e5cd478')).toBe(true);
      expect(isHashedSessionMcpName('mcp:antigravity:kite-dispatch_3619f333')).toBe(true);
      expect(isHashedSessionMcpName('supabase_mcp')).toBe(false);
      expect(isHashedSessionMcpName('kite-dispatch')).toBe(false);
    });

    it('filters hashed session cache rows and collapses doubled kite-dispatch_kite-dispatch rows', async () => {
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });

      vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'list_provider_mcp_servers') {
          return {
            allServers: [
              {
                id: 'mcp:antigravity:kite-dispatch_3619f333',
                name: 'kite-dispatch_3619f333',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                toolCount: 4,
                tools: ['t1', 't2', 't3', 't4'],
              },
              {
                id: 'mcp:antigravity:gentle-ai-engram_engram_5e5cd478',
                name: 'gentle-ai-engram_engram_5e5cd478',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                toolCount: 2,
                tools: ['mem_save', 'mem_search'],
              },
              {
                id: 'mcp:antigravity:kite-dispatch_kite-dispatch',
                name: 'kite-dispatch_kite-dispatch',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                toolCount: 2,
                tools: ['kite_show', 'kite_ctx'],
              },
              {
                id: 'mcp:antigravity:kite-dispatch',
                name: 'kite-dispatch',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                toolCount: 2,
                tools: ['kite_ctx', 'kite_swarm'],
              },
            ],
          };
        }
        return {};
      });

      render(
        <AgentMcpSection
          engine="antigravity"
          disabledPluginIds={[]}
          onToggleServer={vi.fn()}
        />
      );

      const dispatchSwitches = await screen.findAllByRole('switch', {
        name: /Enable kite-dispatch for this agent/i,
      });
      expect(dispatchSwitches).toHaveLength(1);
      expect(screen.queryByRole('switch', { name: /3619f333/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('switch', { name: /5e5cd478/i })).not.toBeInTheDocument();
      expect(screen.queryByText('kite-dispatch_kite-dispatch')).not.toBeInTheDocument();
      expect(screen.getByText(/3 tools/)).toBeInTheDocument();
    });

    it('renders plugin MCP servers appearing in both list_provider_mcp_servers and usePluginConnections only once', async () => {
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [
          { id: 'supabase', state: 'connected', account: 'team-org', message: null },
        ],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });

      vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'list_provider_mcp_servers') {
          return {
            allServers: [
              {
                id: 'mcp:antigravity:supabase_mcp',
                name: 'supabase_mcp',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                pluginId: 'supabase',
                toolCount: 5,
                tools: ['execute_sql', 'list_tables', 'apply_migration', 'get_logs', 'get_project'],
              },
              {
                id: 'supabase_mcp',
                name: 'supabase_mcp',
                provider: 'kite',
                providerLabel: 'Extension',
                pluginId: 'supabase',
                toolCount: 0,
                tools: [],
              },
            ],
          };
        }
        return {};
      });

      const user = userEvent.setup();
      render(
        <AgentMcpSection
          engine="antigravity"
          disabledPluginIds={[]}
          onToggleServer={vi.fn()}
        />
      );

      expect(await screen.findAllByRole('switch', { name: /supabase/i })).toHaveLength(1);

      await user.click(screen.getByRole('button', { name: /All Providers/i }));
      expect(screen.getAllByRole('switch', { name: /supabase/i })).toHaveLength(1);
    });

    it('matches disabledPluginIds canonically whether stored as mcp:antigravity:context7 or context7', async () => {
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });

      vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
        if (cmd === 'list_provider_mcp_servers') {
          return {
            allServers: [
              {
                id: 'mcp:antigravity:context7',
                name: 'context7',
                provider: 'antigravity',
                providerLabel: 'Antigravity',
                toolCount: 2,
                tools: ['resolve-library-id', 'query-docs'],
              },
            ],
          };
        }
        return {};
      });

      const user = userEvent.setup();
      const onToggleServer = vi.fn();
      const { rerender } = render(
        <AgentMcpSection
          engine="antigravity"
          disabledPluginIds={['context7']}
          onToggleServer={onToggleServer}
        />
      );

      const switchWithBareDisabled = await screen.findByRole('switch', {
        name: /Enable context7 for this agent/i,
      });
      expect(switchWithBareDisabled).toHaveAttribute('aria-checked', 'false');

      // Re-enabling passes the stored disabled ID so AgentSettingsTab can remove it
      await user.click(switchWithBareDisabled);
      expect(onToggleServer).toHaveBeenCalledWith('context7');

      rerender(
        <AgentMcpSection
          engine="antigravity"
          disabledPluginIds={['mcp:antigravity:context7']}
          onToggleServer={onToggleServer}
        />
      );
      expect(
        screen.getByRole('switch', { name: /Enable context7 for this agent/i })
      ).toHaveAttribute('aria-checked', 'false');

      rerender(
        <AgentMcpSection
          engine="antigravity"
          disabledPluginIds={[]}
          onToggleServer={onToggleServer}
        />
      );
      expect(
        screen.getByRole('switch', { name: /Enable context7 for this agent/i })
      ).toHaveAttribute('aria-checked', 'true');
    });
  });

  describe('Live bilingual localization (en / es)', () => {
    it('updates Agent Settings, Proactive Posture, Tool Policy, and MCP labels live when switching between en and es', () => {
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });

      render(
        <AgentSettingsTab
          settingsDraft={defaultDraft}
          setSettingsDraft={vi.fn()}
          settingsDirty={false}
          setSettingsDirty={vi.fn()}
          onSaveSettings={vi.fn()}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.getByText('Proactive Posture')).toBeInTheDocument();
      expect(screen.getByText('On Demand')).toBeInTheDocument();
      expect(screen.getByText('Integrations & MCP Servers')).toBeInTheDocument();
      expect(screen.getByText('Tool Policies & Sandbox Guardrails')).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Postura proactiva')).toBeInTheDocument();
      expect(screen.getByText('Bajo demanda')).toBeInTheDocument();
      expect(screen.getByText('Proactivo')).toBeInTheDocument();
      expect(screen.getByText('Autónomo')).toBeInTheDocument();
      expect(screen.getByText('Integraciones y servidores MCP')).toBeInTheDocument();
      expect(screen.getByText('Políticas de herramientas y barreras de sandbox')).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Permitir' }).length).toBeGreaterThan(0);

      act(() => {
        setAppLocale('en');
      });

      expect(screen.getByText('Proactive Posture')).toBeInTheDocument();
      expect(screen.getByText('On Demand')).toBeInTheDocument();
    });
  });

  describe('Continuous Evolution capability toggle', () => {
    it('renders the toggle, flips aria-checked, and submits continuousEvolutionEnabled on save', async () => {
      const user = userEvent.setup();
      vi.spyOn(pluginHook, 'usePluginConnections').mockReturnValue({
        connections: [],
        ready: true,
        error: null,
        pending: false,
        action: vi.fn(),
        refresh: vi.fn(),
      });
      const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue({});

      let currentDraft: AgentSettingsDraft = {
        ...defaultDraft,
        continuousEvolutionEnabled: false,
      };
      const setSettingsDraft = vi.fn((updater) => {
        currentDraft = typeof updater === 'function' ? updater(currentDraft) : updater;
      });
      const setSettingsDirty = vi.fn();

      const { rerender } = render(
        <AgentSettingsTab
          agentId="agent-evo-1"
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={false}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={undefined as unknown as () => Promise<void>}
          onRevertSettings={vi.fn()}
        />
      );

      const toggle = screen.getByTestId('agent-evolution-toggle');
      expect(toggle).toHaveAttribute('aria-checked', 'false');

      await user.click(toggle);

      expect(setSettingsDirty).toHaveBeenCalledWith(true);
      expect(currentDraft.continuousEvolutionEnabled).toBe(true);

      rerender(
        <AgentSettingsTab
          agentId="agent-evo-1"
          settingsDraft={currentDraft}
          setSettingsDraft={setSettingsDraft}
          settingsDirty={true}
          setSettingsDirty={setSettingsDirty}
          onSaveSettings={undefined as unknown as () => Promise<void>}
          onRevertSettings={vi.fn()}
        />
      );

      expect(screen.getByTestId('agent-evolution-toggle')).toHaveAttribute('aria-checked', 'true');

      const saveButton = screen.getByRole('button', { name: 'Save' });
      await user.click(saveButton);

      expect(invokeSpy).toHaveBeenCalledWith(
        'update_agent_profile',
        expect.objectContaining({
          agentId: 'agent-evo-1',
          continuousEvolutionEnabled: true,
        })
      );
    });
  });

  describe('Canonical defaultProviderOptions effort normalization (S12)', () => {
    it('reads both canonical { id: effort, value } and legacy { provider, effort } and writes canonical shape', () => {
      expect(readEffortFromProviderOptions([{ id: 'effort', value: 'high' }])).toBe('high');
      expect(readEffortFromProviderOptions([{ provider: 'antigravity', effort: 'xhigh' }])).toBe('xhigh');
      expect(readEffortFromProviderOptions([])).toBeNull();

      expect(
        writeEffortIntoProviderOptions(
          [
            { provider: 'antigravity', effort: 'medium' },
            { id: 'customFlag', value: true },
          ],
          'high'
        )
      ).toEqual([
        { id: 'customFlag', value: true },
        { id: 'effort', value: 'high' },
      ]);

      expect(
        writeEffortIntoProviderOptions([{ id: 'effort', value: 'high' }], null)
      ).toEqual([]);
    });
  });
});
