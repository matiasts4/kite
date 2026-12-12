import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

vi.mock('../ChatView', async () => {
  const { useMessages } = await import('../../../lib/i18n');
  const { agentShellHubMessages } = await import('../../../lib/i18n/messages/agentShellHub');

  return {
    ChatView: (props: any) => {
      const { t } = useMessages(agentShellHubMessages);
      const uh = props.unifiedHeader;
      return (
        <div
          data-testid="mock-chat-view"
          data-workspace-id={props.workspaceId ?? 'null'}
          data-workspaces-count={props.workspaces ? props.workspaces.length : 0}
          data-thread-id={props.threadId ?? 'null'}
          data-has-unified-header={uh ? 'true' : 'false'}
        >
          <span>Mock Chat View: {props.agentName}</span>
          {uh ? (
            <div data-testid="mock-unified-header">
              {uh.currentRunningCount > 0 ? (
                <span>{t('workingCount', { count: uh.currentRunningCount })}</span>
              ) : null}
              {uh.onOpenRooms ? (
                <button
                  type="button"
                  aria-label={t('openAgentRoomsAria')}
                  onClick={uh.onOpenRooms}
                >
                  {t('rooms')}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t('toggleInspectorAria')}
                aria-pressed={uh.inspectorVisible}
                onClick={uh.onToggleInspector}
              >
                <span>{t('inspectorLabel')}</span>
                {uh.needsYouCount > 0 || uh.sensitiveApprovalCount > 0 ? (
                  <span
                    data-testid="agent-inspector-approval-count"
                    aria-label={
                      uh.sensitiveApprovalCount > 0
                        ? t(
                            uh.sensitiveApprovalCount === 1
                              ? 'sensitiveApprovalOne'
                              : 'sensitiveApprovalMany',
                            { count: uh.sensitiveApprovalCount },
                          )
                        : t(uh.needsYouCount === 1 ? 'itemsNeedYouOne' : 'itemsNeedYouMany', {
                            count: uh.needsYouCount,
                          })
                    }
                  >
                    {uh.sensitiveApprovalCount > 0 ? uh.sensitiveApprovalCount : uh.needsYouCount}
                  </span>
                ) : uh.pendingSuggestionsCount > 0 ? (
                  <span
                    className="agent-header-btn__dot"
                    aria-label={t(
                      uh.pendingSuggestionsCount === 1
                        ? 'pendingProposalOne'
                        : 'pendingProposalMany',
                      { count: uh.pendingSuggestionsCount },
                    )}
                  />
                ) : null}
              </button>
              <button
                type="button"
                aria-label={t('editAgentAria')}
                onClick={uh.onToggleEdit}
              >
                {t('configureLabel')}
              </button>
            </div>
          ) : null}
        </div>
      );
    },
  };
});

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

  it('hides module tabs and terminal toggle in chats mode, opens 4 config modules under Edit, forwards selectedThreadId, and wires onOpenThread', async () => {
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

      // Module tabs and Chat | Terminal switcher stay hidden during normal chatting, and 0 working pill is omitted
      expect(screen.queryByRole('button', { name: 'Agent Chats' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Skills' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Memory' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Interaction surface' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('mock-terminal')).not.toBeInTheDocument();
      expect(screen.queryByText('0 working')).not.toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByTestId('mock-chat-view').getAttribute('data-thread-id')).toBe('agent-thread-77');
        expect(screen.getByTestId('mock-chat-view').getAttribute('data-has-unified-header')).toBe('true');
      });

      // Clicking Configure opens the 4 consolidated configuration tabs (General, Memory, Skills, Automation)
      await user.click(screen.getByRole('button', { name: 'Edit agent' }));
      expect(screen.getByRole('button', { name: 'Back to chat' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent General' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Memory' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Skills' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Agent Automation' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Items' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Agent Suggestions' })).not.toBeInTheDocument();

      // Skills and Memory receive agent/workspace context props
      await user.click(screen.getByRole('button', { name: 'Agent Skills' }));
      const skillsTab = await screen.findByTestId('mock-skills-tab');
      expect(skillsTab).toHaveAttribute('data-agent-id', 'agent-1');
      expect(skillsTab).toHaveAttribute('data-workspace-id', 'ws-repo-99');

      await user.click(screen.getByRole('button', { name: 'Agent Memory' }));
      const memoryTab = await screen.findByTestId('mock-memory-tab');
      expect(memoryTab).toHaveAttribute('data-agent-id', 'agent-1');
      expect(memoryTab).toHaveAttribute('data-workspace-id', 'ws-repo-99');
      expect(memoryTab).toHaveAttribute('data-places', '["Workspace Alpha"]');

      // Automation houses Playbooks and Audit sub-switch + wires onOpenThread via kite:select-thread
      await user.click(screen.getByRole('button', { name: 'Agent Automation' }));
      await user.click(await screen.findByRole('button', { name: 'Open Playbook Thread' }));
      await user.click(screen.getByRole('tab', { name: 'Agent Audit' }));
      await user.click(await screen.findByRole('button', { name: 'Open Audit Thread' }));
      expect(selectedThreadEvents).toEqual([
        { threadId: 'pb-thread-1', mode: 'chat' },
        { threadId: 'audit-thread-1', mode: 'chat' },
      ]);

      // Bundle modal onImported dispatches kite:agents-changed and refreshes starters
      await user.click(await screen.findByRole('button', { name: 'Trigger Bundle Imported' }));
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

  it('defaults Inbox closed when unset, opens on toggle and kite:open-agent-inspector, and renders standalone Group Rooms (S3/S4)', async () => {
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

    const { container } = render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    // Inbox starts closed when localStorage is unset
    await waitFor(() => {
      expect(screen.getByLabelText('2 items need you')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('agent-control-panel')).not.toBeInTheDocument();

    const toggleBtn = screen.getByRole('button', { name: 'Toggle agent inspector' });
    expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggleBtn);
    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();
    expect(window.localStorage.getItem('kite:agent-inspector-open')).toBe('true');
    expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('2');
    expect(screen.getByTestId('control-panel-suggestions-badge')).toHaveTextContent('1');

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

    // Rooms renders its own standalone header with Back to chat and ZERO single-agent face tabs
    await user.click(screen.getByRole('button', { name: 'Open agent rooms' }));
    expect(await screen.findByText('No agent group rooms yet')).toBeInTheDocument();
    expect(container.querySelector('.agent-pane__header--rooms')).toBeInTheDocument();
    expect(container.querySelector('.agent-face-tabs')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Back to chat' }));
    expect(screen.getByTestId('mock-chat-view')).toBeInTheDocument();
  });

  it('assigns a unique Lucide icon to every module tab inside the 4-tab .agent-face-tabs (S4)', () => {
    const { container } = render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        initialMode="settings"
      />
    );

    const tabs = Array.from(container.querySelectorAll('.agent-face-tabs button.ui-tab'));
    expect(tabs).toHaveLength(4);

    const iconSignatures = tabs.map((tab) => {
      const svg = tab.querySelector('svg');
      return svg ? `${svg.getAttribute('class') ?? ''}::${svg.innerHTML}` : '';
    });

    expect(iconSignatures.every(Boolean)).toBe(true);
    expect(new Set(iconSignatures).size).toBe(4);
  });

  it('auto-collapses AgentControlPanel below 1120px, opens drawer on click, and opens Templates/Create with AI from empty state (S3/S4)', async () => {
    window.localStorage.setItem('kite:agent-inspector-open', 'true');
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

    // Empty state: Browse Templates -> Templates tab, New Agent -> Create with AI tab
    rerender(
      <AgentsView
        agents={[]}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
      />
    );

    expect(container.querySelector('section.pane.empty-roster-surface.empty-surface')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Browse Templates' }));
    expect(await screen.findByRole('tab', { name: 'Templates' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Cancel agent creation/i }));

    fireEvent.click(await screen.findByRole('button', { name: 'New Agent' }));
    expect(await screen.findByRole('tab', { name: 'Create with AI' })).toHaveAttribute('aria-selected', 'true');
  });

  it('live-refreshes inspector badges and agent mind on agent items, suggestions, turn-settled, and focus events (S3/S4)', async () => {
    window.localStorage.setItem('kite:agent-inspector-open', 'true');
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

    const customTab = await screen.findByRole('tab', { name: /^Custom$/i });
    expect(customTab).toHaveAttribute('aria-selected', 'true');
    const nameInput = screen.getByLabelText(/^Name$/i) as HTMLInputElement;
    expect(nameInput.value).toBe(firstTemplate.name);
    const briefInput = screen.getByLabelText(/^Brief$/i) as HTMLTextAreaElement;
    expect(briefInput.value).toBe(firstTemplate.brief);

    fireEvent.click(screen.getByRole('button', { name: /Cancel agent creation/i }));

    const blankBtn = await screen.findByRole('button', { name: /Blank Agent/i });
    fireEvent.click(blankBtn);

    const customTabAfterBlank = await screen.findByRole('tab', { name: /^Custom$/i });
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

  it('switches AgentsView header, 4 module tabs, and empty state live between en and es', async () => {
    const user = userEvent.setup();
    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Edit agent' })).toHaveTextContent('Configure');
    expect(screen.getByRole('button', { name: 'Open agent rooms' })).toHaveTextContent('Rooms');

    await user.click(screen.getByRole('button', { name: 'Edit agent' }));
    expect(screen.getByRole('button', { name: 'Agent General' })).toHaveTextContent('General');
    expect(screen.getByRole('button', { name: 'Agent Memory' })).toHaveTextContent('Memory');
    expect(screen.getByRole('button', { name: 'Agent Skills' })).toHaveTextContent('Skills');
    expect(screen.getByRole('button', { name: 'Agent Automation' })).toHaveTextContent('Automation');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Volver al chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'General del agente' })).toHaveTextContent('General');
    expect(screen.getByRole('button', { name: 'Memoria del agente' })).toHaveTextContent('Memoria');
    expect(screen.getByRole('button', { name: 'Habilidades del agente' })).toHaveTextContent('Habilidades');
    expect(screen.getByRole('button', { name: 'Automatización del agente' })).toHaveTextContent('Automatización');
    expect(screen.queryByRole('button', { name: 'Elementos del agente' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sugerencias del agente' })).not.toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'Agent General' })).toHaveTextContent('General');
  });

  it('redirects legacy items and suggestions view modes cleanly to chats and opens Inbox (S4)', async () => {
    render(
      <AgentsView
        agents={[mockAgent]}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        initialMode="suggestions"
      />
    );

    expect(await screen.findByTestId('agent-control-panel')).toBeInTheDocument();
    expect(screen.getByTestId('mock-chat-view')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Suggestions/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('binds Chat, Memory, and Skills to agent Primary Place instead of mismatched Code-mode workspace and dispatches kite:routines-changed on save', async () => {
    const user = userEvent.setup();
    const routinesChangedSpy = vi.fn();
    window.addEventListener('kite:routines-changed', routinesChangedSpy);
    const evoAgent = {
      ...mockAgent,
      id: 'agent-evo',
      name: 'Evolution Architect',
      placeDisplayNames: ['C:\\Repos\\kite'],
    };
    const mindCalls = { count: 0 };
    vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'load_agent_profile') {
        return { ...mockFullProfile, ...evoAgent };
      }
      if (cmd === 'load_agent_mind') {
        mindCalls.count += 1;
        return {
          agentId: 'agent-evo',
          exists: true,
          memoryPath: 'memory.md',
          userPath: 'USER.md',
          memoryText: '',
          userText: '',
          skills: [],
          skillCatalog: [],
          learnedEntries: [],
          compiledPreview: '',
        };
      }
      if (cmd === 'list_agent_starters') return [];
      if (cmd === 'list_agent_suggestions') return { agentId: 'agent-evo', suggestions: [], dismissedTitles: [], pendingCount: 0 };
      if (cmd === 'update_agent_profile') {
        return { ...evoAgent, placeDisplayNames: args?.placeDisplayNames ?? evoAgent.placeDisplayNames };
      }
      return null;
    });

    try {
      render(
        <AgentsView
          agents={[evoAgent]}
          workspaceId="ws-crm"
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
          selectedAgentId="agent-evo"
          onSelectAgent={vi.fn()}
        />
      );

      await waitFor(() => {
        expect(screen.getByTestId('mock-chat-view')).toHaveAttribute('data-workspace-id', 'ws-kite');
      });

      await user.click(screen.getByRole('button', { name: 'Edit agent' }));
      await user.click(screen.getByRole('button', { name: 'Agent Skills' }));
      expect(screen.getByTestId('mock-skills-tab')).toHaveAttribute('data-workspace-id', 'ws-kite');

      await user.click(screen.getByRole('button', { name: 'Agent Memory' }));
      expect(screen.getByTestId('mock-memory-tab')).toHaveAttribute('data-workspace-id', 'ws-kite');

      const baselineMindCalls = mindCalls.count;
      await user.click(screen.getByRole('button', { name: 'Agent General' }));
      const addInput = await screen.findByRole('textbox', { name: /Add folder or place name/i });
      await user.type(addInput, 'C:\\Repos\\kite-docs');
      await user.click(screen.getByRole('button', { name: /^Add$/i }));
      await user.click(screen.getByRole('button', { name: /Save/i }));

      await waitFor(() => {
        expect(routinesChangedSpy).toHaveBeenCalled();
        expect(mindCalls.count).toBeGreaterThan(baselineMindCalls);
      });
    } finally {
      window.removeEventListener('kite:routines-changed', routinesChangedSpy);
    }
  });

  it('pins primary Argos at the top of the Agents roster with Primary badge and protects against unpin/delete (S1)', async () => {
    const { AgentsEnvironmentHub } = await import('./AgentsEnvironmentHub');
    const { AgentSettingsTab } = await import('./AgentSettingsTab');
    const onTogglePinAgent = vi.fn();
    const onDeleteAgent = vi.fn();

    const argosAgent = {
      ...mockAgent,
      id: 'a1111111-1111-4111-8111-111111111111',
      name: 'Argos',
      engine: 'antigravity',
      pinned: false, // Even if a stale snapshot passes false, primary Argos stays pinned first
      order: 5,
      isPrimary: true,
      nonDeletable: true,
    };
    const otherAgent = {
      ...mockAgent,
      id: 'c3333333-3333-4333-8333-333333333333',
      name: 'Orion',
      engine: 'antigravity',
      pinned: true,
      order: 0,
    };

    const { rerender } = render(
      <AgentsEnvironmentHub
        agents={[otherAgent, argosAgent]}
        tab="agents"
        onOpenAgentChat={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        onTogglePinAgent={onTogglePinAgent}
        onDeleteAgent={onDeleteAgent}
        onCreateCustomAgent={vi.fn()}
      />
    );

    const cards = await screen.findAllByTestId(/^hub-agent-card-/);
    expect(cards[0]).toHaveAttribute('data-testid', `hub-agent-card-${argosAgent.id}`);
    expect(within(cards[0]!).getByText(/^Primary$/i)).toBeInTheDocument();

    const argosPinBtn = within(cards[0]!).getByRole('button', { name: /Argos/i, pressed: true });
    expect(argosPinBtn).toBeDisabled();
    expect(within(cards[0]!).queryByRole('button', { name: /Delete Argos/i })).not.toBeInTheDocument();

    // Non-primary agent keeps delete & unpin controls active
    const orionDeleteBtn = within(cards[1]!).getByRole('button', { name: /Delete Orion/i });
    expect(orionDeleteBtn).toBeEnabled();

    // AgentSettingsTab hides/disables delete for primary Argos
    rerender(
      <AgentSettingsTab
        agentId={argosAgent.id}
        settingsDraft={{
          name: 'Argos',
          purpose: 'Primary system coordinator',
          engine: 'antigravity',
          memoryBudget: 2800,
          reflectionMode: 'auto',
          allowAgentScheduling: true,
          allowAgentMessaging: true,
          isPrimary: true,
          nonDeletable: true,
        }}
        setSettingsDraft={vi.fn()}
        settingsDirty={false}
        setSettingsDirty={vi.fn()}
        onSaveSettings={vi.fn()}
        onRevertSettings={vi.fn()}
        onDeleteAgent={onDeleteAgent}
      />
    );

    expect(screen.getByText(/Primary system agent/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete Argos/i })).not.toBeInTheDocument();
  });
});
