import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentProfile } from '../../../types';
import { AgentsEnvironmentHub } from './AgentsEnvironmentHub';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  AGENT_TOOL_JOB_EVENT,
  resetAgentUpdatesForTest,
  type ToolJobProgress,
} from '../../../lib/agentUpdates';
import {
  SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY,
  SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY,
  readHiddenSidebarAgentIds,
  readSidebarAgentVisibilityMode,
} from '../../../lib/sidebarAgentPrefs';
import * as ipc from '../../../lib/ipc';
import * as templateIpc from '../../../lib/ipc/agentTemplates';
import * as settingsNav from '../../../lib/settingsNav';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
  isTauriEnvironment: () => true,
  subscribeEvent: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('../../../lib/ipc/agentTemplates', () => ({
  listAgentTemplateCatalog: vi.fn(),
  installAgentTemplateWithParts: vi.fn(),
}));

vi.mock('../../../lib/settingsNav', () => ({
  openSettingsTab: vi.fn(),
}));

function makeAgent(overrides: Partial<AgentProfile> & Pick<AgentProfile, 'id' | 'name'>): AgentProfile {
  return {
    engine: 'antigravity',
    purpose: 'Handle repository tasks cleanly',
    avatar: null,
    createdAtUnixMs: 1000,
    pinned: false,
    order: 0,
    ...overrides,
  };
}

describe('AgentsEnvironmentHub', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAgentUpdatesForTest();
    resetAppLocaleForTests();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_availability' || cmd === 'probe_agent_availability') {
        return {
          hasProbed: true,
          phase: 'ready',
          teammates: [
            { engine: 'antigravity', installed: true },
            { engine: 'claude-code', installed: false },
          ],
        };
      }
      return null;
    });
    vi.mocked(templateIpc.listAgentTemplateCatalog).mockResolvedValue({
      schemaVersion: 1,
      categories: [],
      skills: [],
      templates: [],
    });
  });

  afterEach(() => {
    cleanup();
    resetAgentUpdatesForTest();
    resetAppLocaleForTests();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
  });

  it('filters agents, toggles pin/hide sidebar visibility, and navigates to chat/configure', async () => {
    const onOpenAgentChat = vi.fn();
    const onOpenAgentSettings = vi.fn();
    const onTogglePinAgent = vi.fn();

    render(
      <AgentsEnvironmentHub
        agents={[
          makeAgent({ id: 'a-1', name: 'Orion', pinned: true }),
          makeAgent({ id: 'a-2', name: 'Ship Guard', pinned: false, engine: 'claude-code' }),
        ]}
        onOpenAgentChat={onOpenAgentChat}
        onOpenAgentSettings={onOpenAgentSettings}
        onTogglePinAgent={onTogglePinAgent}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    expect(screen.getByTestId('hub-agent-card-a-1')).toBeInTheDocument();
    expect(screen.getByTestId('hub-agent-card-a-2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pin Ship Guard to sidebar' }));
    expect(onTogglePinAgent).toHaveBeenCalledWith('a-2', true);

    fireEvent.click(screen.getByRole('button', { name: 'Hide Orion from sidebar' }));
    expect(readHiddenSidebarAgentIds()).toEqual(['a-1']);
    expect(onTogglePinAgent).toHaveBeenCalledWith('a-1', false);

    const rosterFilters = screen.getByRole('group', { name: 'Roster filter' });
    fireEvent.click(within(rosterFilters).getByRole('button', { name: /Hidden/i }));
    expect(screen.getByTestId('hub-agent-card-a-1')).toBeInTheDocument();
    expect(screen.queryByTestId('hub-agent-card-a-2')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Chat with Orion' }));
    expect(onOpenAgentChat).toHaveBeenCalledWith('a-1');

    fireEvent.click(screen.getByRole('button', { name: 'Configure Orion' }));
    expect(onOpenAgentSettings).toHaveBeenCalledWith('a-1');
  });

  it('renders live 3D AgentsHubHero showcase, switches featured roster bot, and forwards actions & template suggestions', () => {
    const onOpenAgentChat = vi.fn();
    const onOpenAgentSettings = vi.fn();
    const onCustomizeTemplate = vi.fn();

    render(
      <AgentsEnvironmentHub
        agents={[
          makeAgent({ id: 'a-1', name: 'Orion', pinned: true }),
          makeAgent({ id: 'a-2', name: 'Ship Guard', engine: 'claude-code' }),
        ]}
        onOpenAgentChat={onOpenAgentChat}
        onOpenAgentSettings={onOpenAgentSettings}
        onCustomizeTemplate={onCustomizeTemplate}
        onCreateCustomAgent={vi.fn()}
      />
    );

    expect(screen.getByTestId('agents-hub-hero')).toBeInTheDocument();
    expect(screen.getByTestId('agents-hub-hero-name')).toHaveTextContent('Orion');

    fireEvent.click(screen.getByTestId('agents-hub-hero-select-a-2'));
    expect(screen.getByTestId('agents-hub-hero-name')).toHaveTextContent('Ship Guard');

    fireEvent.click(screen.getByTestId('agents-hub-hero-chat'));
    expect(onOpenAgentChat).toHaveBeenCalledWith('a-2');

    fireEvent.click(screen.getByTestId('agents-hub-hero-customize'));
    expect(onOpenAgentSettings).toHaveBeenCalledWith('a-2');

    const suggestionGrid = screen.getByTestId('agents-hub-hero-suggestions');
    const firstSuggestion = suggestionGrid.querySelector('[data-testid^="agents-hub-hero-suggestion-"]') as HTMLElement;
    expect(firstSuggestion).toBeInTheDocument();
    fireEvent.click(firstSuggestion);
    expect(onCustomizeTemplate).toHaveBeenCalledTimes(1);
  });

  it('renders embedded Templates gallery and installs a selected template directly', async () => {
    const onAgentCreated = vi.fn();
    const onOpenAgentChat = vi.fn();
    const installedAgent = makeAgent({ id: 'a-new', name: 'Ship Guard' });
    vi.mocked(templateIpc.installAgentTemplateWithParts).mockResolvedValue({
      installed: true,
      created: true,
      templateId: 'ship-guard',
      agentId: 'a-new',
      agent: installedAgent,
      installedSkillIds: [],
      seededRoutineIds: [],
      soulWritten: true,
    });

    render(
      <AgentsEnvironmentHub
        agents={[]}
        initialTab="templates"
        onOpenAgentChat={onOpenAgentChat}
        onOpenAgentSettings={vi.fn()}
        onAgentCreated={onAgentCreated}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    const search = await screen.findByRole('searchbox', { name: /Search agent templates/i });
    expect(search).toBeInTheDocument();

    const installBtn = screen.getByRole('button', { name: /Create from template/i });
    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(templateIpc.installAgentTemplateWithParts).toHaveBeenCalled();
    });
    expect(onAgentCreated).toHaveBeenCalledWith(installedAgent);
    expect(onOpenAgentChat).toHaveBeenCalledWith('a-new');
  });

  it('configures sidebar display policy and opens Settings -> Subagents from Environment tab', async () => {
    render(
      <AgentsEnvironmentHub
        agents={[makeAgent({ id: 'a-1', name: 'Orion', pinned: true })]}
        initialTab="environment"
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    const policyGroup = screen.getByRole('group', { name: /Sidebar agent display policy/i });
    const pinnedOnlyOption = Array.from(policyGroup.querySelectorAll('button')).find((b) =>
      /Pinned Only/i.test(b.textContent ?? ''),
    )!;
    fireEvent.click(pinnedOnlyOption);
    expect(readSidebarAgentVisibilityMode()).toBe('pinned-only');

    const subagentShortcut = screen.getByRole('button', { name: /Subagent Stack & Models/i });
    fireEvent.click(subagentShortcut);
    expect(settingsNav.openSettingsTab).toHaveBeenCalledWith('subagents');
  });

  it('forwards Customize in Editor payload and Blank Agent trigger from Templates tab', async () => {
    const onCustomizeTemplate = vi.fn();
    const onCreateCustomAgent = vi.fn();

    render(
      <AgentsEnvironmentHub
        agents={[]}
        initialTab="templates"
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCustomizeTemplate={onCustomizeTemplate}
        onCreateCustomAgent={onCreateCustomAgent}
      />,
    );

    const customNameInput = await screen.findByLabelText(/Agent Name \(optional\)/i);
    fireEvent.change(customNameInput, { target: { value: 'My Custom Architect' } });

    fireEvent.click(screen.getByRole('button', { name: /Customize in Editor/i }));
    expect(onCustomizeTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        customName: 'My Custom Architect',
        template: expect.objectContaining({ id: expect.any(String) }),
        engine: expect.any(String),
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Blank Agent/i }));
    expect(onCreateCustomAgent).toHaveBeenCalledTimes(1);
  });

  it('supports controlled tab and onTabChange so explicit re-open lands on requested tab', () => {
    const onTabChange = vi.fn();
    const agents = [makeAgent({ id: 'a-1', name: 'Orion', pinned: true })];

    const { rerender } = render(
      <AgentsEnvironmentHub
        agents={agents}
        tab="agents"
        onTabChange={onTabChange}
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    expect(screen.getByRole('tabpanel', { name: 'My Agents' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Environment/i }));
    expect(onTabChange).toHaveBeenCalledWith('environment');

    rerender(
      <AgentsEnvironmentHub
        agents={agents}
        tab="environment"
        onTabChange={onTabChange}
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );
    expect(screen.getByRole('tabpanel', { name: 'Environment' })).toBeInTheDocument();

    rerender(
      <AgentsEnvironmentHub
        agents={agents}
        tab="agents"
        onTabChange={onTabChange}
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );
    expect(screen.getByRole('tabpanel', { name: 'My Agents' })).toBeInTheDocument();
  });

  it('runs real CLI install job without optimistic lying, surfaces failure/retry/copy, and refreshes on availability event', async () => {
    let codexInstalled = false;
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'get_agent_availability' || cmd === 'probe_agent_availability') {
        return {
          hasProbed: true,
          phase: 'ready',
          teammates: [
            { engine: 'antigravity', installed: true },
            { engine: 'codex', installed: codexInstalled },
            { engine: 'deep-seek', installed: false },
            { engine: 'goose', installed: false },
            { engine: 'hermes', installed: false },
            { engine: 'muse', installed: false },
          ],
        };
      }
      if (cmd === 'start_agent_tool_job') {
        return {
          jobId: 'job-codex-1',
          engine: args?.engine ?? 'codex',
          action: args?.action ?? 'install',
          status: 'running',
          lastLine: 'Downloading Codex CLI...',
          startedAtUnixMs: 1000,
        } satisfies ToolJobProgress;
      }
      return null;
    });

    render(
      <AgentsEnvironmentHub
        agents={[]}
        initialTab="environment"
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    const findCard = (name: string) =>
      screen.getByText(name).closest('.agents-hub__engine-item') as HTMLElement;

    await waitFor(() => {
      expect(within(findCard('Codex')).getByText('Not installed')).toBeInTheDocument();
    });

    // Honest installability tiers: unavailable and manual engines never expose a fake Install button
    expect(within(findCard('DeepSeek Harness')).getByText('Unavailable')).toBeInTheDocument();
    expect(within(findCard('DeepSeek Harness')).queryByRole('button', { name: /Install/i })).toBeNull();
    expect(within(findCard('Muse Code')).getByText('Unavailable')).toBeInTheDocument();
    expect(within(findCard('Muse Code')).queryByRole('button', { name: /Install/i })).toBeNull();
    expect(within(findCard('Goose')).getByText('Manual setup')).toBeInTheDocument();
    expect(within(findCard('Goose')).queryByRole('button', { name: /Install/i })).toBeNull();
    expect(within(findCard('Hermes')).getByText('Manual setup')).toBeInTheDocument();
    expect(within(findCard('Hermes')).getByRole('button', { name: /Copy cmd/i })).toBeInTheDocument();

    // Click Install on Codex -> invokes start_agent_tool_job and stays Installing… (never fake Installed)
    fireEvent.click(within(findCard('Codex')).getByRole('button', { name: /^Install$/i }));
    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith('start_agent_tool_job', {
        engine: 'codex',
        action: 'install',
      });
    });
    expect(
      within(findCard('Codex')).getByText('Installing…', {
        selector: '.agents-hub__engine-status--active',
      }),
    ).toBeInTheDocument();
    expect(within(findCard('Codex')).getByRole('button', { name: /Installing…/i })).toBeDisabled();
    expect(within(findCard('Codex')).getByText('Downloading Codex CLI...')).toBeInTheDocument();
    expect(within(findCard('Codex')).queryByText('Installed')).toBeNull();

    // Simulate failed job event -> shows Install failed, Retry, and Copy cmd
    const agentUpdatesMod = await import('../../../lib/agentUpdates');
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({
      jobId: 'job-codex-2',
      engine: 'codex',
      action: 'install',
      status: 'failed',
      error: 'Installer exited with code 1',
      startedAtUnixMs: 2000,
      finishedAtUnixMs: 2500,
    } satisfies ToolJobProgress);

    await act(async () => {
      await agentUpdatesMod.triggerAgentToolJob('codex', 'install');
    });

    await waitFor(() => {
      expect(within(findCard('Codex')).getByText('Install failed')).toBeInTheDocument();
    });
    expect(within(findCard('Codex')).getByRole('alert')).toHaveTextContent('Installer exited with code 1');
    expect(within(findCard('Codex')).getByRole('button', { name: /Retry/i })).toBeInTheDocument();
    expect(within(findCard('Codex')).getByRole('button', { name: /Copy cmd/i })).toBeInTheDocument();

    // Simulate backend availability event after a real install succeeds -> Codex transitions to Installed
    codexInstalled = true;
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT, {
          detail: {
            hasProbed: true,
            phase: 'ready',
            teammates: [
              { engine: 'antigravity', installed: true },
              { engine: 'codex', installed: true },
            ],
          },
        }),
      );
    });

    await waitFor(() => {
      expect(within(findCard('Codex')).getByText('Installed')).toBeInTheDocument();
    });
    void AGENT_TOOL_JOB_EVENT;
  });

  it('switches Hub tabs, sidebar policy labels, and engine statuses live between en and es', async () => {
    render(
      <AgentsEnvironmentHub
        agents={[makeAgent({ id: 'a-1', name: 'Orion', pinned: true })]}
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onCreateCustomAgent={vi.fn()}
      />,
    );

    expect(screen.getByText('Agents Workspace')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /My Agents/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Templates/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Environment/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Espacio de trabajo de Agentes')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Mis agentes/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Plantillas/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Entorno/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Nuevo agente/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Entorno/i }));
    expect(screen.getByText('Política de visualización de la barra lateral')).toBeInTheDocument();
    expect(screen.getByText('Motores de agentes disponibles')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Agents Workspace')).toBeInTheDocument();
    expect(screen.getByText('Sidebar Display Policy')).toBeInTheDocument();
  });

  it('forwards selected Project workspacePath from Templates gallery to installAgentTemplateWithParts', async () => {
    const onAgentCreated = vi.fn();
    const installedAgent = makeAgent({ id: 'a-evo', name: 'Evolution Architect' });
    vi.mocked(templateIpc.installAgentTemplateWithParts).mockResolvedValue({
      installed: true,
      created: true,
      templateId: 'evolution-architect',
      agentId: 'a-evo',
      agent: installedAgent,
      installedSkillIds: [],
      seededRoutineIds: [],
      soulWritten: true,
    });

    render(
      <AgentsEnvironmentHub
        agents={[]}
        workspaces={[
          {
            id: 'ws-crm',
            displayName: 'crm-conecta',
            path: 'C:\\Repos\\crm-conecta',
            createdAtUnixMs: 1,
            lastOpenedAtUnixMs: 2,
            pinned: false,
            available: true,
          } as any,
          {
            id: 'ws-kite',
            displayName: 'kite',
            path: 'C:\\Repos\\kite',
            createdAtUnixMs: 2,
            lastOpenedAtUnixMs: 1,
            pinned: false,
            available: true,
          } as any,
        ]}
        workspaceId="ws-crm"
        initialTab="templates"
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onAgentCreated={onAgentCreated}
        onCreateCustomAgent={vi.fn()}
      />
    );

    const projectSelect = await screen.findByRole('combobox', { name: 'Project' });
    fireEvent.click(projectSelect);
    const projectLists = screen.getAllByRole('listbox');
    const projectList = projectLists[projectLists.length - 1]!;
    fireEvent.click(within(projectList).getByRole('option', { name: /kite/i }));

    fireEvent.click(screen.getByRole('button', { name: /Create from Template/i }));
    await waitFor(() => {
      expect(templateIpc.installAgentTemplateWithParts).toHaveBeenCalledWith(
        expect.objectContaining({
          workspacePath: 'C:\\Repos\\kite',
        })
      );
    });
  });
});
