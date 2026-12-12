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
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetAppLocaleForTests();
    resetAgentUpdatesForTest();
    window.localStorage.removeItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY);
    window.localStorage.removeItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
  });

  it('caps collapsed visibility to 3 agents by priority and toggles overflow cleanly', () => {
    const agents = Array.from({ length: 10 }, (_, idx) =>
      makeAgent({
        id: `a-${idx + 1}`,
        name: `Agent ${idx + 1}`,
        order: idx,
        pinned: idx === 7, // Agent 8 is pinned -> priority 1
      }),
    );

    const onSelectAgent = vi.fn();
    render(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId={null}
        isAgentSurfaceActive={false}
        onSelectAgent={onSelectAgent}
        onNewAgent={vi.fn()}
        agentActivity={{
          'a-5': { runningCount: 1, needsYou: false, atUnixMs: 5000 }, // priority 2
          'a-3': { runningCount: 0, needsYou: true, needsYouCount: 2, atUnixMs: 4000 }, // priority 2
        }}
      />,
    );

    expect(MAX_COLLAPSED_SIDEBAR_AGENTS).toBe(3);
    const rows = document.querySelectorAll('.sidebar-agent-row');
    expect(rows).toHaveLength(3);
    expect(screen.getByText('Agent 8')).toBeInTheDocument();
    expect(screen.getByText('Agent 5')).toBeInTheDocument();
    expect(screen.getByText('Agent 3')).toBeInTheDocument();
    expect(screen.queryByText('Agent 1')).not.toBeInTheDocument();

    const moreBtn = screen.getByRole('button', { name: /\+7 more/i });
    fireEvent.click(moreBtn);

    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(10);
    expect(screen.getByText('Agent 1')).toBeInTheDocument();

    const lessBtn = screen.getByRole('button', { name: /Show less/i });
    fireEvent.click(lessBtn);
    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(3);
  });

  it('auto-reveals a hidden selected agent when agent surface is active and supports search', () => {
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

    expect(result.visibleAgents).toHaveLength(3);
    expect(result.visibleAgents.map((a) => a.id)).toContain('a-6');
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

    expect(screen.getByText('Security Reviewer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Security Reviewer/i })).toHaveAttribute('aria-current', 'page');
    const avatarSvg = document.querySelector('.sidebar-agent-row__select svg');
    expect(avatarSvg).toHaveAttribute('width', '26');
    expect(avatarSvg).toHaveAttribute('height', '26');

    rerender(
      <SidebarAgentsBand
        agents={agents}
        selectedAgentId="a-6"
        isAgentSurfaceActive={false}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        searchQuery="codex"
      />,
    );

    expect(document.querySelectorAll('.sidebar-agent-row')).toHaveLength(1);
    expect(screen.getByText('Security Reviewer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Security Reviewer/i })).not.toHaveAttribute('aria-current', 'page');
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

  it('keeps Needs you badge clickable alongside Pin/Settings actions without CSS hover suppression', () => {
    const onSelectAgent = vi.fn();
    const onOpenNeedsYou = vi.fn();
    const onTogglePinAgent = vi.fn();
    const onOpenAgentSettings = vi.fn();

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
        agentActivity={{
          'a-1': { runningCount: 0, needsYou: true, needsYouCount: 1, atUnixMs: 2000 },
        }}
      />,
    );

    const needsYouBtn = screen.getByTestId('agent-row-needs-you');
    const pinBtn = screen.getByRole('button', { name: 'Pin Ship Guard' });
    const settingsBtn = screen.getByRole('button', { name: 'Settings for Ship Guard' });

    fireEvent.click(needsYouBtn);
    expect(onSelectAgent).toHaveBeenCalledTimes(1);
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);

    fireEvent.click(pinBtn);
    expect(onTogglePinAgent).toHaveBeenCalledWith('a-1', true);

    fireEvent.click(settingsBtn);
    expect(onOpenAgentSettings).toHaveBeenCalledWith('a-1');
    expect(onSelectAgent).toHaveBeenCalledTimes(1);
  });
});
