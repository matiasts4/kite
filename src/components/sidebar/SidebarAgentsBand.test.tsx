import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import type { AgentProfile } from '../../types';
import {
  SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY,
  SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY,
  writeHiddenSidebarAgentIds,
  writeSidebarAgentVisibilityMode,
} from '../../lib/sidebarAgentPrefs';
import {
  MAX_COLLAPSED_SIDEBAR_AGENTS,
  SidebarAgentsBand,
  selectVisibleSidebarAgents,
} from './SidebarAgentsBand';
import {
  AGENTS_SPLIT_DEFAULT_HEIGHT,
  AGENTS_SPLIT_HEIGHT_STORAGE_KEY,
  AGENTS_SPLIT_MAX_HEIGHT,
  AGENTS_SPLIT_MIN_HEIGHT,
} from './SidebarAgentsSplit';
import { mergeAgentRailActivity, startAgentEngineInstall } from './agentRailHelpers';
import { AGENT_AVAILABILITY_CHANGED_EVENT, resetAgentUpdatesForTest } from '../../lib/agentUpdates';
import * as ipc from '../../lib/ipc';

function makeAgent(overrides: Partial<AgentProfile> & Pick<AgentProfile, 'id' | 'name'>): AgentProfile {
  return {
    engine: 'claude',
    purpose: 'Assist with repository tasks',
    avatar: null,
    createdAtUnixMs: 1000,
    pinned: false,
    order: 0,
    ...overrides,
  };
}

describe('SidebarAgentsBand', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    resetAgentUpdatesForTest();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
    window.localStorage.removeItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetAppLocaleForTests();
    resetAgentUpdatesForTest();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
    window.localStorage.removeItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY);
  });

  it('caps collapsed visibility to 3 agents in fixed order without reordering by pin or activity', () => {
    const agents = Array.from({ length: 10 }, (_, idx) =>
      makeAgent({
        id: `a-${idx + 1}`,
        name: `Agent ${idx + 1}`,
        order: idx,
        pinned: idx === 7, // Agent 8 is pinned -> still stays at position 8
      }),
    );

    const onSelectAgent = vi.fn();
    const { rerender } = render(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={onSelectAgent}
        onNewAgent={vi.fn()}
        agentActivity={{
          'a-5': { runningCount: 1, needsYou: false, atUnixMs: 5000 },
          'a-3': { runningCount: 0, needsYou: true, needsYouCount: 2, atUnixMs: 4000 },
        }}
      />,
    );

    expect(MAX_COLLAPSED_SIDEBAR_AGENTS).toBe(3);
    const rows = document.querySelectorAll('.sidebar-agent-row');
    expect(rows).toHaveLength(3);
    expect(Array.from(rows).map((row) => row.querySelector('.sidebar-agent-row__name')?.textContent)).toEqual([
      'Agent 1',
      'Agent 2',
      'Agent 3',
    ]);
    expect(screen.queryByText('Agent 8')).not.toBeInTheDocument();

    const moreBtn = screen.getByRole('button', { name: /\+7 more/i });
    fireEvent.click(moreBtn);

    const expandedRows = document.querySelectorAll('.sidebar-agent-row');
    expect(expandedRows).toHaveLength(10);
    expect(
      Array.from(expandedRows).map((row) => row.querySelector('.sidebar-agent-row__name')?.textContent),
    ).toEqual(Array.from({ length: 10 }, (_, i) => `Agent ${i + 1}`));

    // Subsequent activity spikes must never move agents around
    rerender(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-6"
        isAgentSurfaceActive={true}
        onSelectAgent={onSelectAgent}
        onNewAgent={vi.fn()}
        agentActivity={{
          'a-9': { runningCount: 2, needsYou: false, atUnixMs: 99_000 },
          'a-5': { runningCount: 0, unreadCount: 1, atUnixMs: 88_000 },
        }}
      />,
    );

    const rowsAfterUpdate = document.querySelectorAll('.sidebar-agent-row');
    expect(
      Array.from(rowsAfterUpdate).map((row) => row.querySelector('.sidebar-agent-row__name')?.textContent),
    ).toEqual(Array.from({ length: 10 }, (_, i) => `Agent ${i + 1}`));

    const lessBtn = screen.getByRole('button', { name: /Show less/i });
    fireEvent.click(lessBtn);
    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(3);
  });

  it('keeps collapsed order fixed when an off-slice agent is selected and supports search', () => {
    const agents = Array.from({ length: 6 }, (_, idx) =>
      makeAgent({
        id: `a-${idx + 1}`,
        name: idx === 5 ? 'Security Reviewer' : `Specialist ${idx + 1}`,
        engine: idx === 5 ? 'codex' : 'claude',
        order: idx,
      }),
    );

    const result = selectVisibleSidebarAgents({
      agents,
      selectedAgentId: 'a-6',
      isAgentSurfaceActive: true,
      expanded: false,
      searchQuery: '',
    });

    expect(result.visibleAgents.map((a) => a.id)).toEqual(['a-1', 'a-2', 'a-3']);
    expect(result.hiddenCount).toBe(3);

    const { rerender } = render(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-6"
        isAgentSurfaceActive={true}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        searchQuery=""
      />,
    );

    expect(screen.getByText('Specialist 1')).toBeInTheDocument();
    expect(screen.queryByText('Security Reviewer')).not.toBeInTheDocument();

    rerender(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-6"
        isAgentSurfaceActive={true}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        searchQuery="codex"
      />,
    );

    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(1);
    expect(screen.getByText('Security Reviewer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Security Reviewer/i })).toHaveAttribute('aria-current', 'page');
    const avatarSvg = document.querySelector('.sidebar-agent-row__select svg');
    expect(avatarSvg).toHaveAttribute('width', '34');
    expect(avatarSvg).toHaveAttribute('height', '34');
  });

  it('routes agent selection, new agent creation, and needs-you shortcut without rendering Group Rooms in the upper Agents band', () => {
    const onSelectAgent = vi.fn();
    const onNewAgent = vi.fn();
    const onOpenNeedsYou = vi.fn();
    const onOpenRooms = vi.fn();
    const onSelectGroupRoom = vi.fn();
    const onNewGroupRoom = vi.fn();

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-1', name: 'Ship Guard' })]}
        selectedAgentId="a-1"
        isAgentSurfaceActive={true}
        activeAgentNav={null}
        onSelectAgent={onSelectAgent}
        onNewAgent={onNewAgent}
        onOpenNeedsYou={onOpenNeedsYou}
        onOpenRooms={onOpenRooms}
        groupRooms={[{ id: 'room-1', name: 'Release Ops', memberAgentIds: ['a-1', 'a-2'] }]}
        selectedGroupId="room-1"
        onSelectGroupRoom={onSelectGroupRoom}
        onNewGroupRoom={onNewGroupRoom}
        agentActivity={{
          'a-1': { runningCount: 0, needsYou: true, needsYouCount: 1, atUnixMs: 2000 },
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Ship Guard' }));
    expect(onSelectAgent).toHaveBeenCalledWith('a-1');

    fireEvent.click(screen.getByTestId('agent-row-needs-you'));
    expect(onSelectAgent).toHaveBeenCalledWith('a-1');
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'New agent' }));
    expect(onNewAgent).toHaveBeenCalledTimes(1);

    // Group Rooms moved to the lower Sidebar footer instead of cluttering the upper Agents band.
    expect(screen.queryByRole('button', { name: /Group Rooms/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Release Ops/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /\+ New group room/i })).toBeNull();
  });

  it('supports manage hub trigger, pinned-only mode, hidden agents, and Hide from Sidebar context action', () => {
    const onOpenAgentsHub = vi.fn();
    const onTogglePinAgent = vi.fn();
    const onOpenMenu = vi.fn();
    const agents = [
      makeAgent({ id: 'a-1', name: 'Orion', pinned: true, order: 0 }),
      makeAgent({ id: 'a-2', name: 'Ship Guard', pinned: false, order: 1 }),
      makeAgent({ id: 'a-3', name: 'Docs Helper', pinned: false, order: 2 }),
    ];

    const { rerender } = render(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-1"
        isAgentSurfaceActive={false}
        activeAgentNav="hub"
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onTogglePinAgent={onTogglePinAgent}
        onOpenAgentsHub={onOpenAgentsHub}
        onOpenMenu={onOpenMenu}
      />,
    );

    const manageBtn = screen.getByTestId('sidebar-agents-manage');
    expect(manageBtn).toHaveClass('sidebar-agents-band__icon-btn--active');
    fireEvent.click(manageBtn);
    expect(onOpenAgentsHub).toHaveBeenCalledWith('agents');

    writeSidebarAgentVisibilityMode('pinned-only');
    rerender(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-1"
        isAgentSurfaceActive={false}
        activeAgentNav={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onTogglePinAgent={onTogglePinAgent}
        onOpenAgentsHub={onOpenAgentsHub}
        onOpenMenu={onOpenMenu}
      />,
    );

    expect(screen.getByText('Orion')).toBeInTheDocument();
    expect(screen.queryByText('Ship Guard')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /All agents \(3\)/i })).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Orion' }));
    const menuArg = onOpenMenu.mock.calls[0]?.[0];
    const hideItem = menuArg.sections.flat().find((item: { id: string }) => item.id === 'hide-agent');
    expect(hideItem?.title).toBe('Hide from Sidebar');
    hideItem.action();
    expect(onTogglePinAgent).toHaveBeenCalledWith('a-1', false);

    writeHiddenSidebarAgentIds(['a-1', 'a-2', 'a-3']);
    rerender(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-1"
        isAgentSurfaceActive={false}
        activeAgentNav={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onTogglePinAgent={onTogglePinAgent}
        onOpenAgentsHub={onOpenAgentsHub}
      />,
    );

    const emptyManageBtn = screen.getByRole('button', { name: /No pinned agents/i });
    fireEvent.click(emptyManageBtn);
    expect(onOpenAgentsHub).toHaveBeenCalledTimes(2);
  });

  it('starts real tool install jobs without optimistic availability lies and updates on backend availability event', async () => {
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue({
      jobId: 'job-codex-sidebar',
      engine: 'codex',
      action: 'install',
      status: 'running',
      startedAtUnixMs: 1000,
    });
    const onUpdateAvailability = vi.fn();

    await startAgentEngineInstall(
      'codex',
      { hasProbed: true, codex: false },
      undefined,
      onUpdateAvailability,
    );

    expect(invokeSpy).toHaveBeenCalledWith('start_agent_tool_job', {
      engine: 'codex',
      action: 'install',
    });
    expect(invokeSpy).not.toHaveBeenCalledWith('start_agent_install', expect.anything());
    expect(onUpdateAvailability).not.toHaveBeenCalled();

    // Unsupported/manual engines must not trigger install jobs
    invokeSpy.mockClear();
    await startAgentEngineInstall('deep-seek', { hasProbed: true, 'deep-seek': false });
    await startAgentEngineInstall('goose', { hasProbed: true, goose: false });
    expect(invokeSpy).not.toHaveBeenCalled();

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-1', name: 'Codex Runner', engine: 'codex' })]}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        availability={{ hasProbed: true, codex: false }}
        onUpdateAvailability={onUpdateAvailability}
      />,
    );

    window.dispatchEvent(
      new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT, {
        detail: {
          hasProbed: true,
          phase: 'ready',
          teammates: [{ engine: 'codex', installed: true }],
        },
      }),
    );

    expect(onUpdateAvailability).toHaveBeenCalledWith({
      hasProbed: true,
      codex: true,
    });
    isTauriSpy.mockRestore();
  });

  it('renders the solid green unread dot on an idle agent row with unread replies', () => {
    render(
      <SidebarAgentsBand
        agents={[
          makeAgent({ id: 'a-unread', name: 'Ship Guard', pinned: true }),
          makeAgent({ id: 'a-idle', name: 'Quiet Helper', pinned: true }),
        ]}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        agentActivity={{
          'a-unread': { runningCount: 0, unreadCount: 2, atUnixMs: 2000 },
          'a-idle': { runningCount: 0, unreadCount: 0, atUnixMs: 1000 },
        }}
      />,
    );

    const unreadRow = screen.getByRole('button', { name: /Ship Guard/i });
    expect(unreadRow.querySelector('[data-testid="agent-row-unread-dot"]')).toBeInTheDocument();

    const idleRow = screen.getByRole('button', { name: /Quiet Helper/i });
    expect(idleRow.querySelector('[data-testid="agent-row-unread-dot"]')).toBeNull();
  });

  it('mounts agent-row.badge decorator natively and clicking badge does not select agent row', async () => {
    const { act } = await import('@testing-library/react');
    const { registerInstalledMod, resetModRegistryForTests } = await import('../../lib/mods/modRegistry');
    const { enableMod, resetRegionModsState } = await import('../../lib/mods/modRuntime');
    const { batchPublishModHostSlices, resetModHostStoreForTests } = await import('../../lib/mods/modHostContext');
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    const onSelectAgent = vi.fn();
    try {
      const { unmount } = render(
        <SidebarAgentsBand
          agents={[makeAgent({ id: 'ag-coord', name: 'Coordinator', pinned: true })]}
          selectedAgentId={null}
          isAgentSurfaceActive={false}
          onSelectAgent={onSelectAgent}
          onNewAgent={vi.fn()}
        />
      );
      expect(screen.queryByTestId('row-badges-agent-row.badge-ag-coord')).toBeNull();

      act(() => {
        registerInstalledMod({
          schemaVersion: 2,
          id: 'agent-swarm-badge',
          name: 'Swarm Tree',
          version: '1.0.0',
          description: 'Agent swarm badge',
          author: 'Kite Code',
          minKiteVersion: '0.1.0',
          category: 'telemetry',
          runtimeKind: 'declarative',
          tags: ['agents'],
          iconName: 'activity',
          allowedRegions: ['agent-row.badge'],
          defaultRegion: 'agent-row.badge',
          dataSources: ['agents'],
          widgets: [{ id: 'sw', kind: 'status-pill', label: 'Swarm', slots: ['agent-row.badge'] }],
        });
        enableMod('agent-swarm-badge', 'agent-row.badge');
        batchPublishModHostSlices({
          agents: [
            { id: 'ag-coord', name: 'Coordinator', status: 'running', tool: 'vitest', threadId: 'th-1' },
            { id: 'ag-w1', name: 'Worker 1', status: 'running', parentId: 'ag-coord' },
          ],
        });
      });

      const badge = screen.getByTestId('row-badge-agent-row.badge-ag-coord-agent-swarm-badge');
      expect(badge).toHaveTextContent('vitest · 1w');
      fireEvent.click(badge);
      expect(onSelectAgent).not.toHaveBeenCalled();
      unmount();
    } finally {
      resetModRegistryForTests();
      resetRegionModsState();
      resetModHostStoreForTests();
    }
  });

  it('preserves railActivity unreadCount across mergeAgentRailActivity and renders unread dot from railActivity', () => {
    const merged = mergeAgentRailActivity(
      { 'a-unread': { runningCount: 0, atUnixMs: 1000 } },
      { 'a-unread': { runningCount: 0, unreadCount: 2, atUnixMs: 2000 } },
    );
    expect(merged['a-unread']?.unreadCount).toBe(2);

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-unread', name: 'Product Owner', pinned: true })]}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        agentActivity={{ 'a-unread': { runningCount: 0, atUnixMs: 1000 } }}
        railActivity={{ 'a-unread': { runningCount: 0, unreadCount: 1, atUnixMs: 2000 } }}
      />,
    );

    const row = screen.getByRole('button', { name: /Product Owner/i });
    expect(row.querySelector('[data-testid="agent-row-unread-dot"]')).toBeInTheDocument();
  });

  it('switches SidebarAgentsBand labels and unread tooltip live between en and es', () => {
    render(
      <SidebarAgentsBand
        agents={[
          makeAgent({ id: 'a-unread', name: 'Product Owner', pinned: true }),
          makeAgent({ id: 'a-wait', name: 'Reviewer', pinned: true }),
          makeAgent({ id: 'a-3', name: 'Helper 3' }),
          makeAgent({ id: 'a-4', name: 'Helper 4' }),
        ]}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onOpenRooms={vi.fn()}
        groupRooms={[{ id: 'room-1', name: 'Release Ops', memberAgentIds: ['a-unread'] }]}
        agentActivity={{
          'a-unread': { runningCount: 0, unreadCount: 2, atUnixMs: 2000 },
          'a-wait': { runningCount: 0, needsYou: true, needsYouCount: 1, atUnixMs: 1000 },
        }}
      />,
    );

    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1 more' })).toBeInTheDocument();
    expect(screen.getByTestId('agent-row-unread-dot')).toHaveAttribute('title', '2 unread replies');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Agentes')).toBeInTheDocument();
    expect(screen.getByText('Requiere tu atención')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1 más' })).toBeInTheDocument();
    expect(screen.queryByText('Salas grupales')).toBeNull();
    expect(screen.getByTestId('agent-row-unread-dot')).toHaveAttribute('title', '2 respuestas sin leer');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+1 more' })).toBeInTheDocument();
  });

  it('declutters header actions to Manage + New Agent and keeps Group Rooms and Campaigns out of the upper Agents band', () => {
    const onOpenAgentsHub = vi.fn();
    const onOpenCampaigns = vi.fn();
    const onOpenRooms = vi.fn();
    const onNewGroupRoom = vi.fn();

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-1', name: 'Ship Guard' })]}
        selectedAgentId="a-1"
        isAgentSurfaceActive={true}
        activeAgentNav={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onOpenAgentsHub={onOpenAgentsHub}
        onOpenCampaigns={onOpenCampaigns}
        campaignsReadyCount={3}
        onOpenRooms={onOpenRooms}
        onNewGroupRoom={onNewGroupRoom}
        groupRooms={[{ id: 'room-1', name: 'Release Ops', memberAgentIds: ['a-1'] }]}
      />,
    );

    const actions = document.querySelector('.sidebar-agents-band__actions');
    expect(actions).not.toBeNull();
    const headerButtons = actions!.querySelectorAll('button');
    expect(headerButtons).toHaveLength(2);
    expect(screen.getByTestId('sidebar-agents-manage')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New agent' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evolution Campaigns' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Group Rooms/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Release Ops/i })).toBeNull();
  });

  it('omits inline Pin/Unpin row button while keeping Needs you, Settings, and context-menu Pin', () => {
    const onSelectAgent = vi.fn();
    const onOpenNeedsYou = vi.fn();
    const onTogglePinAgent = vi.fn();
    const onOpenAgentSettings = vi.fn();
    const onOpenMenu = vi.fn();

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-1', name: 'Ship Guard', pinned: false })]}
        selectedAgentId="a-1"
        isAgentSurfaceActive={true}
        onSelectAgent={onSelectAgent}
        onNewAgent={vi.fn()}
        onOpenNeedsYou={onOpenNeedsYou}
        onTogglePinAgent={onTogglePinAgent}
        onOpenAgentSettings={onOpenAgentSettings}
        onOpenMenu={onOpenMenu}
        agentActivity={{
          'a-1': { runningCount: 0, needsYou: true, needsYouCount: 1, atUnixMs: 2000 },
        }}
      />,
    );

    const needsYouBtn = screen.getByTestId('agent-row-needs-you');
    expect(screen.queryByRole('button', { name: 'Pin Ship Guard' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unpin Ship Guard' })).toBeNull();
    const settingsBtn = screen.getByRole('button', { name: 'Settings for Ship Guard' });

    fireEvent.click(needsYouBtn);
    expect(onSelectAgent).toHaveBeenCalledTimes(1);
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);

    fireEvent.click(settingsBtn);
    expect(onOpenAgentSettings).toHaveBeenCalledWith('a-1');
    expect(onSelectAgent).toHaveBeenCalledTimes(1);

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Ship Guard' }));
    const menuArg = onOpenMenu.mock.calls[0]?.[0];
    const pinItem = menuArg.sections.flat().find((item: { id: string }) => item.id === 'pin-agent');
    expect(pinItem?.title).toBe('Pin Agent');
    pinItem.action();
    expect(onTogglePinAgent).toHaveBeenCalledWith('a-1', true);
  });

  it('renders collapsed-by-default conversation toggles under agents, caps visible rows at 3 with +N more, and selects agent thread on click', () => {
    const onSelectAgent = vi.fn();
    const onSelectAgentThread = vi.fn();

    render(
      <SidebarAgentsBand
        agents={[makeAgent({ id: 'a-1', name: 'Ship Guard', pinned: true })]}
        selectedAgentId="a-1"
        selectedAgentThreadId="thr-2"
        isAgentSurfaceActive={true}
        onSelectAgent={onSelectAgent}
        onSelectAgentThread={onSelectAgentThread}
        onNewAgent={vi.fn()}
        agentActivity={{
          'a-1': {
            runningCount: 2,
            needsYou: true,
            unreadCount: 2,
            childRuns: [
              { id: 'thr-1', threadId: 'thr-1', title: 'Approve deploy key', status: 'waiting', attention: 'approval', pendingApproval: true },
              { id: 'thr-2', threadId: 'thr-2', title: 'Audit API schema', status: 'running', attention: 'running', latestActivity: 'Reading schema.rs' },
              { id: 'thr-3', threadId: 'thr-3', title: 'Check release tags', status: 'running', attention: 'running' },
              { id: 'thr-4', threadId: 'thr-4', title: 'Routine: Nightly summary', status: 'unread', attention: 'unread', unread: true, routineId: 'rt-1' },
              { id: 'thr-5', threadId: 'thr-5', title: 'Draft notes reply', status: 'unread', attention: 'unread', unread: true },
            ],
          },
        }}
      />,
    );

    const toggleBtn = screen.getByRole('button', { name: 'Expand conversations for Ship Guard' });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(toggleBtn).toHaveTextContent('5');
    expect(screen.queryByText('Approve deploy key')).toBeNull();

    fireEvent.click(toggleBtn);
    expect(onSelectAgent).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Collapse conversations for Ship Guard' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    expect(screen.getByText('Approve deploy key')).toBeInTheDocument();
    expect(screen.getByText('Audit API schema')).toBeInTheDocument();
    expect(screen.getByText('Reading schema.rs')).toBeInTheDocument();
    expect(screen.getByText('Check release tags')).toBeInTheDocument();
    expect(screen.queryByText('Routine: Nightly summary')).toBeNull();

    const activeRow = screen.getByRole('button', { name: /^Audit API schema,/i });
    expect(activeRow).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: '+2 more' }));
    expect(screen.getByText('Routine: Nightly summary')).toBeInTheDocument();
    expect(screen.getByText('Draft notes reply')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Routine: Nightly summary,/i }));
    expect(onSelectAgentThread).toHaveBeenCalledWith('a-1', 'thr-4');

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.queryByText('Draft notes reply')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse conversations for Ship Guard' }));
    expect(screen.queryByText('Approve deploy key')).toBeNull();
  });

  it('pins and unpins agent conversations inline without selecting the thread, displays pinned read conversations calmly, and switches pin labels en/es', async () => {
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockResolvedValue(null);
    const onSelectAgentThread = vi.fn();
    const threadsChangedSpy = vi.fn();
    window.addEventListener('kite:threads-changed', threadsChangedSpy);

    try {
      render(
        <SidebarAgentsBand
          agents={[makeAgent({ id: 'a-1', name: 'Ship Guard', pinned: true })]}
          selectedAgentId="a-1"
          selectedAgentThreadId={null}
          isAgentSurfaceActive={true}
          onSelectAgent={vi.fn()}
          onSelectAgentThread={onSelectAgentThread}
          onNewAgent={vi.fn()}
          agentActivity={{
            'a-1': {
              runningCount: 1,
              unreadCount: 1,
              childRuns: [
                {
                  id: 'thr-run',
                  threadId: 'thr-run',
                  title: 'Live Build Check',
                  status: 'running',
                  attention: 'running',
                  pinned: false,
                },
                {
                  id: 'thr-pinned-read',
                  threadId: 'thr-pinned-read',
                  title: 'Architecture Spec',
                  status: 'pinned',
                  attention: 'pinned',
                  pinned: true,
                  unread: false,
                },
                {
                  id: 'thr-unread',
                  threadId: 'thr-unread',
                  title: 'Nightly Digest',
                  status: 'unread',
                  attention: 'unread',
                  pinned: false,
                  unread: true,
                },
              ],
            },
          }}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Expand conversations for Ship Guard' }));

      // Settled pinned conversation shows calm "Pinned" status and filled pin toggle
      expect(screen.getByText('Architecture Spec')).toBeInTheDocument();
      expect(screen.getByText('Pinned')).toBeInTheDocument();

      const pinBuildBtn = screen.getByRole('button', { name: 'Pin Live Build Check' });
      expect(pinBuildBtn).toHaveAttribute('aria-pressed', 'false');

      const unpinSpecBtn = screen.getByRole('button', { name: 'Unpin Architecture Spec' });
      expect(unpinSpecBtn).toHaveAttribute('aria-pressed', 'true');
      expect(unpinSpecBtn).toHaveAttribute('data-pinned', 'true');

      // Pinning a running conversation must NOT trigger navigation
      await act(async () => {
        fireEvent.click(pinBuildBtn);
      });
      expect(onSelectAgentThread).not.toHaveBeenCalled();
      expect(invokeSpy).toHaveBeenCalledWith('set_chat_thread_pinned', {
        supportedSchemaVersion: 1,
        threadId: 'thr-run',
        pinned: true,
      });
      expect(threadsChangedSpy).toHaveBeenCalled();

      // Optimistic toggle updates aria-pressed & aria-label immediately
      const unpinBuildBtn = screen.getByRole('button', { name: 'Unpin Live Build Check' });
      expect(unpinBuildBtn).toHaveAttribute('aria-pressed', 'true');
      expect(unpinBuildBtn).toHaveAttribute('data-pinned', 'true');

      // Live i18n switch en -> es
      act(() => {
        setAppLocale('es');
      });
      expect(screen.getByText('Fijada')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Desfijar Architecture Spec' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Fijar Nightly Digest' })).toBeInTheDocument();

      // Unpinning Architecture Spec invokes set_chat_thread_pinned(..., false)
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Desfijar Architecture Spec' }));
      });
      expect(invokeSpy).toHaveBeenCalledWith('set_chat_thread_pinned', {
        supportedSchemaVersion: 1,
        threadId: 'thr-pinned-read',
        pinned: false,
      });
    } finally {
      window.removeEventListener('kite:threads-changed', threadsChangedSpy);
      isTauriSpy.mockRestore();
    }
  });

  it('shows settled idle conversations with totalConversationCount, zero preload IPC on mount/expand, and lazy pagination on Show more', async () => {
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_chat_summaries') {
        return {
          summaries: [
            // Duplicate of top-3 id should be deduplicated
            {
              id: 'thr-3',
              title: 'Settled Chat 3',
              status: 'idle',
              unread: false,
              isPinned: false,
              provider: 'claude',
            },
            {
              id: 'thr-4',
              title: 'Older Chat 4',
              status: 'idle',
              unread: false,
              isPinned: false,
              provider: 'claude',
              updatedAtUnixMs: Date.now() - 3600_000,
            },
            {
              id: 'thr-5',
              title: 'Older Chat 5',
              status: 'error',
              unread: false,
              isPinned: false,
              provider: 'claude',
            },
          ],
          totalCount: 5,
          hasMore: false,
        };
      }
      return null;
    });
    const onSelectAgentThread = vi.fn();

    try {
      const { container } = render(
        <SidebarAgentsBand
          agents={[makeAgent({ id: 'a-1', name: 'Ship Guard', pinned: false })]}
          selectedAgentId={null}
          selectedAgentThreadId={null}
          onSelectAgent={vi.fn()}
          onSelectAgentThread={onSelectAgentThread}
          onNewAgent={vi.fn()}
          agentActivity={{
            'a-1': {
              runningCount: 0,
              unreadCount: 0,
              needsYou: false,
              totalConversationCount: 5,
              childRuns: [
                {
                  id: 'thr-1',
                  threadId: 'thr-1',
                  title: 'Settled Chat 1',
                  status: 'idle',
                  attention: 'idle',
                  unread: false,
                },
                {
                  id: 'thr-2',
                  threadId: 'thr-2',
                  title: 'Settled Chat 2',
                  status: 'idle',
                  attention: 'idle',
                  unread: false,
                },
                {
                  id: 'thr-3',
                  threadId: 'thr-3',
                  title: 'Settled Chat 3',
                  status: 'idle',
                  attention: 'idle',
                  unread: false,
                },
              ],
            },
          }}
        />,
      );

      // No unread dot on agent row for settled idle conversations
      expect(screen.queryByTestId('agent-row-unread-dot')).toBeNull();
      // Zero preload IPC calls on mount
      expect(invokeSpy).not.toHaveBeenCalledWith('list_agent_chat_summaries', expect.anything());

      const toggleBtn = screen.getByRole('button', { name: 'Expand conversations for Ship Guard' });
      expect(toggleBtn).toHaveTextContent('5');

      // Expand immediately renders top 3 with ZERO IPC calls
      fireEvent.click(toggleBtn);
      expect(invokeSpy).not.toHaveBeenCalledWith('list_agent_chat_summaries', expect.anything());
      expect(screen.getByText('Settled Chat 1')).toBeInTheDocument();
      expect(screen.getByText('Settled Chat 2')).toBeInTheDocument();
      expect(screen.getByText('Settled Chat 3')).toBeInTheDocument();
      expect(container.querySelectorAll('.sidebar-agent-child-row__dot--idle')).toHaveLength(3);
      expect(container.querySelectorAll('.sidebar-agent-child-row__dot--unread')).toHaveLength(0);

      const showMoreBtn = screen.getByRole('button', { name: 'Show more (2)' });
      await act(async () => {
        fireEvent.click(showMoreBtn);
      });

      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledWith('list_agent_chat_summaries', {
        agentId: 'a-1',
        offset: 0,
        limit: 10,
        excludeIds: ['thr-1', 'thr-2', 'thr-3'],
      });

      expect(screen.getByText('Older Chat 4')).toBeInTheDocument();
      expect(screen.getByText('Older Chat 5')).toBeInTheDocument();
      // Deduplicated: Settled Chat 3 appears only once
      expect(screen.getAllByText('Settled Chat 3')).toHaveLength(1);

      // Clicking a lazily loaded row selects it
      fireEvent.click(screen.getByRole('button', { name: /^Older Chat 4,/i }));
      expect(onSelectAgentThread).toHaveBeenCalledWith('a-1', 'thr-4');

      // Pinning a lazily loaded row works identically
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Pin Older Chat 4' }));
      });
      expect(invokeSpy).toHaveBeenCalledWith('set_chat_thread_pinned', {
        supportedSchemaVersion: 1,
        threadId: 'thr-4',
        pinned: true,
      });

      // Show less collapses extra rows back to top 3 and releases lazy state
      fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
      expect(screen.queryByText('Older Chat 4')).toBeNull();
      expect(screen.getByText('Settled Chat 1')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show more (2)' })).toBeInTheDocument();
    } finally {
      isTauriSpy.mockRestore();
      invokeSpy.mockRestore();
    }
  });

  it('shows inline error retry when lazy conversation pagination fails', async () => {
    const isTauriSpy = vi.spyOn(ipc, 'isTauriEnvironment').mockReturnValue(true);
    let shouldFail = true;
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_chat_summaries') {
        if (shouldFail) {
          throw new Error('network timeout');
        }
        return {
          summaries: [
            {
              id: 'thr-4',
              title: 'Recovered Chat 4',
              status: 'idle',
              unread: false,
            },
          ],
          totalCount: 4,
          hasMore: false,
        };
      }
      return null;
    });

    try {
      render(
        <SidebarAgentsBand
          agents={[makeAgent({ id: 'a-1', name: 'Ship Guard' })]}
          selectedAgentId={null}
          onSelectAgent={vi.fn()}
          onNewAgent={vi.fn()}
          agentActivity={{
            'a-1': {
              totalConversationCount: 4,
              childRuns: [
                { id: 'thr-1', threadId: 'thr-1', title: 'Chat 1', status: 'idle', attention: 'idle', unread: false },
                { id: 'thr-2', threadId: 'thr-2', title: 'Chat 2', status: 'idle', attention: 'idle', unread: false },
                { id: 'thr-3', threadId: 'thr-3', title: 'Chat 3', status: 'idle', attention: 'idle', unread: false },
              ],
            },
          }}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Expand conversations for Ship Guard' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Show more (1)' }));
      });

      const retryBtn = screen.getByRole('button', { name: 'Could not load more conversations · Retry' });
      expect(retryBtn).toBeInTheDocument();

      shouldFail = false;
      await act(async () => {
        fireEvent.click(retryBtn);
      });

      expect(screen.getByText('Recovered Chat 4')).toBeInTheDocument();
    } finally {
      isTauriSpy.mockRestore();
      invokeSpy.mockRestore();
    }
  });

  it('renders all agents inside a persisted resizable split seam when resizableSplit is enabled', () => {
    window.localStorage.setItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY, '210');
    const agents = Array.from({ length: 7 }, (_, idx) =>
      makeAgent({
        id: `a-${idx + 1}`,
        name: `Agent ${idx + 1}`,
        order: idx,
      }),
    );

    render(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        resizableSplit
      />,
    );

    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(7);
    expect(screen.queryByRole('button', { name: /\+4 more/i })).toBeNull();

    const scrollEl = screen.getByTestId('sidebar-agents-split-scroll');
    const gripEl = screen.getByTestId('sidebar-agents-split-grip');
    expect(scrollEl).toHaveStyle({ maxHeight: '210px' });
    expect(gripEl).toHaveAttribute('role', 'separator');
    expect(gripEl).toHaveAttribute('aria-orientation', 'horizontal');
    expect(gripEl).toHaveAttribute('aria-valuenow', '210');

    // Keyboard resizing + clamping + persistence
    fireEvent.keyDown(gripEl, { key: 'ArrowDown' });
    expect(scrollEl).toHaveStyle({ maxHeight: '226px' });
    expect(window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY)).toBe('226');

    fireEvent.keyDown(gripEl, { key: 'ArrowUp' });
    expect(scrollEl).toHaveStyle({ maxHeight: '210px' });

    fireEvent.keyDown(gripEl, { key: 'Home' });
    expect(scrollEl).toHaveStyle({ maxHeight: `${AGENTS_SPLIT_MIN_HEIGHT}px` });
    expect(window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY)).toBe(
      String(AGENTS_SPLIT_MIN_HEIGHT),
    );

    fireEvent.keyDown(gripEl, { key: 'End' });
    expect(scrollEl).toHaveStyle({ maxHeight: `${AGENTS_SPLIT_MAX_HEIGHT}px` });
    expect(window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY)).toBe(
      String(AGENTS_SPLIT_MAX_HEIGHT),
    );

    // Double-click resets to default
    fireEvent.doubleClick(gripEl);
    expect(scrollEl).toHaveStyle({ maxHeight: `${AGENTS_SPLIT_DEFAULT_HEIGHT}px` });
    expect(window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY)).toBe(
      String(AGENTS_SPLIT_DEFAULT_HEIGHT),
    );

    // Pointer drag updates height and persists on pointerup
    fireEvent.pointerDown(gripEl, { button: 0, clientY: 200 });
    expect(gripEl).toHaveAttribute('data-dragging', 'true');
    fireEvent.pointerMove(window, { clientY: 248 });
    expect(scrollEl).toHaveStyle({ maxHeight: `${AGENTS_SPLIT_DEFAULT_HEIGHT + 48}px` });
    fireEvent.pointerUp(window);
    expect(gripEl).not.toHaveAttribute('data-dragging');
    expect(window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY)).toBe(
      String(AGENTS_SPLIT_DEFAULT_HEIGHT + 48),
    );
  });

  it('portals the agent hover summary card outside the split scroll container so it cannot clip or trigger a spurious scrollbar', () => {
    vi.useFakeTimers();
    try {
      render(
        <SidebarAgentsBand
          agents={[makeAgent({ id: 'argos', name: 'Argos', purpose: 'Primary system agent' })]}
          selectedAgentId="argos"
          isAgentSurfaceActive
          onSelectAgent={vi.fn()}
          onNewAgent={vi.fn()}
          resizableSplit
        />,
      );

      const scrollEl = screen.getByTestId('sidebar-agents-split-scroll');
      const row = document.querySelector('.sidebar-agent-row') as HTMLElement;
      expect(row).toBeTruthy();

      fireEvent.mouseEnter(row);
      act(() => {
        vi.advanceTimersByTime(350);
      });

      const tooltip = screen.getByRole('tooltip');
      expect(tooltip).toHaveClass('ck-hover-card');
      expect(scrollEl.contains(tooltip)).toBe(false);
      expect(tooltip.parentElement).toBe(document.body);

      fireEvent.mouseLeave(row);
      expect(screen.queryByRole('tooltip')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
