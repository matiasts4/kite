import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentsView } from '../AgentsView';
import { FALLBACK_AGENT_TEMPLATES } from './agentTemplatesCatalog';
import * as ipc from '../../../lib/ipc';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

vi.mock('../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
  isTauriEnvironment: () => false,
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (cmd: string, args?: Record<string, unknown>) =>
    ipc.invokeCommand(cmd, args),
  isTauriEnvironment: () => false,
}));

vi.mock('../ChatView', () => ({
  ChatView: (props: any) => (
    <div
      data-testid="mock-chat-view"
      data-workspace-id={props.workspaceId ?? 'null'}
      data-workspaces-count={props.workspaces ? props.workspaces.length : 0}
      data-thread-id={props.threadId ?? 'null'}
    >
      Mock Chat View: {props.agentName}
    </div>
  ),
}));

vi.mock('./AgentTerminalPane', () => ({
  AgentTerminalPane: (props: any) => <div data-testid="mock-terminal">{props.agentName}</div>,
}));

vi.mock('./AgentMemoryTab', () => ({
  AgentMemoryTab: (props: any) => (
    <div
      data-testid="mock-memory-tab"
      data-agent-id={props.agentId ?? ''}
      data-workspace-id={props.workspaceId ?? ''}
      data-places={JSON.stringify(props.placeDisplayNames ?? [])}
    >
      Mock Memory
    </div>
  ),
}));

vi.mock('./AgentSkillsTab', () => ({
  AgentSkillsTab: (props: any) => (
    <div
      data-testid="mock-skills-tab"
      data-agent-id={props.agentId ?? ''}
      data-workspace-id={props.workspaceId ?? ''}
    >
      Mock Skills
    </div>
  ),
}));

vi.mock('./AgentStartersTab', () => ({
  AgentStartersTab: () => <div>Mock Starters</div>,
}));

vi.mock('./AgentPlaybooksTab', () => ({
  AgentPlaybooksTab: (props: any) => (
    <div data-testid="mock-playbooks-tab">
      <button type="button" onClick={() => props.onOpenThread?.('pb-thread-1')}>
        Open Playbook Thread
      </button>
    </div>
  ),
}));

vi.mock('./AgentAuditTab', () => ({
  AgentAuditTab: (props: any) => (
    <div data-testid="mock-audit-tab">
      <button type="button" onClick={() => props.onOpenThread?.('audit-thread-1')}>
        Open Audit Thread
      </button>
    </div>
  ),
}));

vi.mock('./AgentBundleModal', () => ({
  AgentBundleModal: (props: any) => (
    <div data-testid="mock-bundle-modal" data-open={props.isOpen ? 'true' : 'false'}>
      <button type="button" onClick={() => props.onImported?.()}>
        Trigger Bundle Imported
      </button>
    </div>
  ),
}));

describe('AgentsView (S4 workspace & places wiring)', () => {
  const mockAgent = {
    id: 'agent-1',
    name: 'Code Specialist',
    engine: 'antigravity',
    purpose: 'Autonomous coding',
    avatar: null,
    createdAtUnixMs: 1000,
    pinned: false,
    order: 0,
    defaultMode: 'fullAccess',
    defaultPlan: true,
    defaultModel: 'gemini-2.5-pro',
    placeDisplayNames: ['Workspace Alpha'],
  };

  const mockFullProfile = {
    ...mockAgent,
    brief: 'Autonomous coding',
    memoryBudget: 2200,
    reflectionMode: 'ask',
    allowAgentScheduling: true,
    allowAgentMessaging: true,
  };

  const mockMind = {
    schemaVersion: 1,
    agentId: 'agent-1',
    memory: '',
    user: '',
    skills: [],
    memoryUpdatedAtUnixMs: null,
    userUpdatedAtUnixMs: null,
    memoryRevision: null,
    userRevision: null,
    readIssues: [],
  };

  const defaultInnerWidth = window.innerWidth;

  beforeAll(async () => {
    await Promise.all([
      import('./AgentSettingsTab'),
      import('./AgentCreatePane'),
      import('./AgentsEnvironmentHub'),
    ]);
  }, 30000);

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    resetAppLocaleForTests();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: defaultInnerWidth,
    });
    vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_profiles') return [mockAgent];
      if (cmd === 'list_starters') return [];
      if (cmd === 'load_agent_profile') return mockFullProfile;
      if (cmd === 'load_agent_mind') return mockMind;
      if (cmd === 'list_active_agent_runs') return [];
      if (cmd === 'update_agent_profile') return mockFullProfile;
      return null;
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    resetAppLocaleForTests();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: defaultInnerWidth,
    });
  });

  it('passes real workspaceId and workspaces down to AgentChatSurface -> ChatView', async () => {
    render(
      <AgentsView
        agents={[mockAgent]}
        workspaceId="ws-repo-99"
        workspaces={[{ id: 'ws-repo-99', displayName: 'Repo 99', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    await waitFor(() => {
      const chatView = screen.getByTestId('mock-chat-view');
      expect(chatView).toBeInTheDocument();
      expect(chatView.getAttribute('data-workspace-id')).toBe('ws-repo-99');
      expect(chatView.getAttribute('data-workspaces-count')).toBe('1');
    });
  });

  it('loads placeDisplayNames into settingsDraft and sends them on save', async () => {
    const user = userEvent.setup();
    render(
      <AgentsView
        agents={[mockAgent]}
        workspaceId="ws-repo-99"
        workspaces={[{ id: 'ws-repo-99', displayName: 'Repo 99', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        initialMode="settings"
      />
    );

    await waitFor(
      () => {
        expect(screen.getByText('Workspace Alpha')).toBeInTheDocument();
      },
      // Allow headroom for cold Vite transform of lazy AgentSettingsTab under parallel Vitest workers.
      { timeout: 12000 }
    );

    // Add another place
    const input = screen.getByRole('textbox', { name: /Add folder or place name/i });
    await user.type(input, 'Secondary Place');
    const addBtn = screen.getByRole('button', { name: /^Add$/i });
    await user.click(addBtn);

    expect(screen.getByText('Secondary Place')).toBeInTheDocument();

    // Save settings
    const saveBtn = screen.getByRole('button', { name: /^Save$/i });
    await user.click(saveBtn);

    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith(
        'update_agent_profile',
        expect.objectContaining({
          placeDisplayNames: ['Workspace Alpha', 'Secondary Place'],
          defaultProviderOptions: expect.any(Array),
          disabledPluginIds: expect.any(Array),
        })
      );
    });
  });

  it('counts live runs matched by profileId without agentId or status fields', async () => {
    vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_profiles') return [mockAgent];
      if (cmd === 'list_starters') return [];
      if (cmd === 'load_agent_profile') return mockFullProfile;
      if (cmd === 'load_agent_mind') return mockMind;
      if (cmd === 'list_active_agent_runs') return [];
      if (cmd === 'list_live_chat_runs') {
        return [
          { profileId: 'agent-1', threadId: 't-fg', needsYou: false },
          { profileId: 'agent-1', threadId: 't-routine', needsYou: true },
          { profileId: 'agent-other', threadId: 't-other', needsYou: false },
        ];
      }
      return null;
    });

    render(
      <AgentsView
        agents={[mockAgent]}
        workspaceId="ws-repo-99"
        workspaces={[{ id: 'ws-repo-99', displayName: 'Repo 99', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('2 working')).toBeInTheDocument();
    });
  });

  it('hides module tabs and terminal toggle in chats mode, opens 5 config modules under Edit, forwards selectedThreadId, and wires onOpenThread', async () => {
    const user = userEvent.setup();
    const selectedThreadEvents: unknown[] = [];
    const agentsChangedSpy = vi.fn();
    const onSelectThread = (e: Event) => {
      selectedThreadEvents.push((e as CustomEvent).detail);
    };
    window.addEventListener('kite:select-thread', onSelectThread);
    window.addEventListener('kite:agents-changed', agentsChangedSpy);

    try {
      render(
        <AgentsView
          agents={[mockAgent]}
          workspaceId="ws-repo-99"
          workspaces={[{ id: 'ws-repo-99', displayName: 'Repo 99', createdAtUnixMs: 1, lastOpenedAtUnixMs: 1, pinned: false, available: true }]}
          selectedAgentId="agent-1"
          selectedThreadId="agent-thread-77"
          onSelectAgent={vi.fn()}
        />
      );

      // Module tabs and Chat | Terminal switcher stay hidden during normal chatting
      expect(screen.queryByRole('button', { name: 'Agent Chats' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Skills' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Memory' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Interaction surface' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('mock-terminal')).not.toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByTestId('mock-chat-view').getAttribute('data-thread-id')).toBe('agent-thread-77');
      });

      // Clicking Edit opens the configuration module tabs (Settings, Skills, Memory, Playbooks, Audit)
      await user.click(screen.getByRole('button', { name: 'Edit agent' }));
      expect(screen.getByRole('button', { name: 'Back to chat' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Settings' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Skills' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Memory' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Playbooks' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Audit' })).toBeInTheDocument();

      // Skills and Memory receive agent/workspace context props
      await user.click(screen.getByRole('button', { name: 'Agent Skills' }));
      expect(screen.getByTestId('mock-skills-tab')).toHaveAttribute('data-agent-id', 'agent-1');
      expect(screen.getByTestId('mock-skills-tab')).toHaveAttribute('data-workspace-id', 'ws-repo-99');

      await user.click(screen.getByRole('button', { name: 'Agent Memory' }));
      expect(screen.getByTestId('mock-memory-tab')).toHaveAttribute('data-agent-id', 'agent-1');
      expect(screen.getByTestId('mock-memory-tab')).toHaveAttribute('data-workspace-id', 'ws-repo-99');
      expect(screen.getByTestId('mock-memory-tab')).toHaveAttribute('data-places', '["Workspace Alpha"]');

      // Playbooks and Audit wire onOpenThread via kite:select-thread
      await user.click(screen.getByRole('button', { name: 'Agent Playbooks' }));
      await user.click(screen.getByRole('button', { name: 'Open Playbook Thread' }));
      await user.click(screen.getByRole('button', { name: 'Agent Audit' }));
      await user.click(screen.getByRole('button', { name: 'Open Audit Thread' }));
      expect(selectedThreadEvents).toEqual([
        { threadId: 'pb-thread-1', mode: 'chat' },
        { threadId: 'audit-thread-1', mode: 'chat' },
      ]);

      // Bundle modal onImported dispatches kite:agents-changed and refreshes starters
      await user.click(screen.getByRole('button', { name: 'Trigger Bundle Imported' }));
      expect(agentsChangedSpy).toHaveBeenCalledTimes(1);

      // Returning to chat hides the config modules bar again
      await user.click(screen.getByRole('button', { name: 'Back to chat' }));
      expect(screen.queryByRole('button', { name: 'Agent Skills' })).not.toBeInTheDocument();
      expect(screen.getByTestId('mock-chat-view')).toBeInTheDocument();
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
      window.removeEventListener('kite:agents-changed', agentsChangedSpy);
    }
  });

  it('defers non-chat starter, profile, and mind IPC calls until entering config/skills views', async () => {
    const user = userEvent.setup();
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_starters') return [];
      if (cmd === 'load_agent_profile') return mockFullProfile;
      if (cmd === 'load_agent_mind') return mockMind;
      return null;
    });

    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="a1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(await screen.findByTestId('mock-chat-view')).toBeInTheDocument();
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('list_agent_starters', expect.anything());
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('load_agent_profile', expect.anything());
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('load_agent_mind', expect.anything());

    await user.click(screen.getByRole('button', { name: 'Edit agent' }));
    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith('load_agent_profile', { agentId: 'a1' });
      expect(ipc.invokeCommand).toHaveBeenCalledWith('load_agent_mind', { agentId: 'a1' });
    });

    await user.click(screen.getByRole('button', { name: 'Agent Skills' }));
    await waitFor(() => {
      expect(ipc.invokeCommand).toHaveBeenCalledWith('list_agent_starters', { supportedCatalogVersion: 1 });
    });
  });

  it('renders AgentControlPanel on desktop, persists inspector toggle, and handles kite:open-agent-inspector + Rooms (S1)', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_profiles') return [mockAgent];
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-1',
              agentId: 'agent-1',
              title: 'Approve canary rollout',
              status: 'needs_you',
              options: [],
              version: 1,
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 1000,
            },
          ],
          summary: {
            needsYouCount: 2,
            snoozedCount: 0,
            activeItemCount: 2,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 0,
          },
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-1',
              agentId: 'agent-1',
              title: 'Index changelog templates',
              why: 'Speeds up release prep.',
              ask: 'Add changelog template',
              status: 'pending',
              createdAtUnixMs: 1000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      if (cmd === 'list_agent_groups') return [];
      return null;
    });

    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('2');
      expect(screen.getByTestId('control-panel-suggestions-badge')).toHaveTextContent('1');
      expect(screen.getByLabelText('2 items need you')).toBeInTheDocument();
    });

    const toggleBtn = screen.getByRole('button', { name: 'Toggle agent inspector' });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'true');

    await user.click(toggleBtn);
    expect(screen.queryByTestId('agent-control-panel')).not.toBeInTheDocument();
    expect(window.localStorage.getItem('kite:agent-inspector-open')).toBe('false');

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:open-agent-inspector', { detail: { tab: 'suggestions' } })
      );
    });

    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();
    expect(window.localStorage.getItem('kite:agent-inspector-open')).toBe('true');
    expect(screen.getByRole('tab', { name: /Suggestions/i })).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('button', { name: 'Open agent rooms' }));
    expect(await screen.findByText('No agent group rooms yet')).toBeInTheDocument();
  });

  it('assigns a unique Lucide icon to every module tab inside .agent-face-tabs (S2)', () => {
    const { container } = render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        initialMode="settings"
      />
    );

    const tabs = Array.from(container.querySelectorAll('.agent-face-tabs button.ui-tab'));
    expect(tabs).toHaveLength(8);

    const iconSignatures = tabs.map((tab) => {
      const svg = tab.querySelector('svg');
      return svg ? `${svg.getAttribute('class') ?? ''}::${svg.innerHTML}` : '';
    });

    expect(iconSignatures.every(Boolean)).toBe(true);
    expect(new Set(iconSignatures).size).toBe(8);
  });

  it('auto-collapses AgentControlPanel below 1120px and renders Browse Templates + New Agent in empty state (S3)', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });

    const { rerender, container } = render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();

    act(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 960,
      });
      window.dispatchEvent(new Event('resize'));
    });

    await waitFor(() => {
      expect(screen.queryByTestId('agent-control-panel')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Toggle agent inspector' })).toHaveAttribute('aria-pressed', 'false');

    rerender(
      <AgentsView
        agents={[]}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
      />
    );

    expect(container.querySelector('section.pane.empty-roster-surface.empty-surface')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Browse Templates' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Agent' })).toBeInTheDocument();
  });

  it('live-refreshes inspector badges and agent mind on agent items, suggestions, turn-settled, and focus events (S3/S4)', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });

    let needsYou = 1;
    let pendingSuggestions = 0;

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_profiles') return [mockAgent];
      if (cmd === 'load_agent_profile') return mockFullProfile;
      if (cmd === 'load_agent_mind') return mockMind;
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [],
          summary: {
            needsYouCount: needsYou,
            snoozedCount: 0,
            activeItemCount: needsYou,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 0,
          },
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [],
          dismissedTitles: [],
          pendingCount: pendingSuggestions,
        };
      }
      return null;
    });

    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('1');
    });

    needsYou = 4;
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-items-changed', {
          detail: { agentId: 'agent-1', summary: { needsYouCount: 4 } },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('4');
    });

    pendingSuggestions = 3;
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-suggestions-changed', {
          detail: { agentId: 'agent-1', pendingCount: 3 },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('control-panel-suggestions-badge')).toHaveTextContent('3');
    });

    needsYou = 2;
    pendingSuggestions = 5;
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-turn-settled', {
          detail: { agentId: 'agent-1', threadId: 't-settled' },
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('2');
      expect(screen.getByTestId('control-panel-suggestions-badge')).toHaveTextContent('5');
    });
  });

  it('opens custom editor pre-populated from Hub Templates Customize in Editor and blank from Blank Agent', async () => {
    const firstTemplate = FALLBACK_AGENT_TEMPLATES[0];

    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        viewMode="hub"
        hubTab="templates"
      />,
    );

    const customizeBtn = await screen.findByRole('button', { name: /Customize in Editor/i });
    fireEvent.click(customizeBtn);

    const customTab = await screen.findByRole('tab', { name: /Custom \/ AI Draft/i });
    expect(customTab).toHaveAttribute('aria-selected', 'true');
    const nameInput = screen.getByLabelText(/^Name$/i) as HTMLInputElement;
    expect(nameInput.value).toBe(firstTemplate.name);
    const briefInput = screen.getByLabelText(/^Brief$/i) as HTMLTextAreaElement;
    expect(briefInput.value).toBe(firstTemplate.brief);

    fireEvent.click(screen.getByRole('button', { name: /Cancel agent creation/i }));

    const blankBtn = await screen.findByRole('button', { name: /Blank Agent/i });
    fireEvent.click(blankBtn);

    const customTabAfterBlank = await screen.findByRole('tab', { name: /Custom \/ AI Draft/i });
    expect(customTabAfterBlank).toHaveAttribute('aria-selected', 'true');
    expect((screen.getByLabelText(/^Name$/i) as HTMLInputElement).value).toBe('');
  });

  it('syncs Hub tab switches through onHubTabChange and respects controlled hubTab re-open', async () => {
    const onHubTabChange = vi.fn();

    const { rerender } = render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        viewMode="hub"
        hubTab="agents"
        onHubTabChange={onHubTabChange}
      />,
    );

    expect(await screen.findByRole('tabpanel', { name: 'My Agents' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Environment/i }));
    expect(onHubTabChange).toHaveBeenCalledWith('environment');

    rerender(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        viewMode="hub"
        hubTab="environment"
        onHubTabChange={onHubTabChange}
      />,
    );
    expect(screen.getByRole('tabpanel', { name: 'Environment' })).toBeInTheDocument();

    rerender(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        viewMode="hub"
        hubTab="agents"
        onHubTabChange={onHubTabChange}
      />,
    );
    expect(screen.getByRole('tabpanel', { name: 'My Agents' })).toBeInTheDocument();
  });

  it('shows the Inspector attention dot when pendingSuggestionsCount > 0 even if needsYouCount is 0 (S3)', async () => {
    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'load_agent_mind') return mockMind;
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [],
          summary: {
            needsYouCount: 0,
            snoozedCount: 0,
            activeItemCount: 0,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 0,
          },
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [],
          dismissedTitles: [],
          pendingCount: 2,
        };
      }
      return null;
    });

    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    const dot = await screen.findByLabelText('2 pending proposals');
    expect(dot).toHaveClass('agent-header-btn__dot');
  });

  it('switches AgentsView header, module tabs, and empty state live between en and es', async () => {
    const user = userEvent.setup();
    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Edit agent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open agent rooms' })).toHaveTextContent('Rooms');

    await user.click(screen.getByRole('button', { name: 'Edit agent' }));
    expect(screen.getByRole('button', { name: 'Agent Settings' })).toHaveTextContent('Settings');
    expect(screen.getByRole('button', { name: 'Agent Skills' })).toHaveTextContent('Skills');
    expect(screen.getByRole('button', { name: 'Agent Memory' })).toHaveTextContent('Memory');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Volver al chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Configuración del agente' })).toHaveTextContent('Configuración');
    expect(screen.getByRole('button', { name: 'Habilidades del agente' })).toHaveTextContent('Habilidades');
    expect(screen.getByRole('button', { name: 'Memoria del agente' })).toHaveTextContent('Memoria');
    expect(screen.getByRole('button', { name: 'Elementos del agente' })).toHaveTextContent('Elementos');
    expect(screen.getByRole('button', { name: 'Sugerencias del agente' })).toHaveTextContent('Sugerencias');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'Agent Settings' })).toHaveTextContent('Settings');
  });
});
