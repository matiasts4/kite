import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { AgentRoster } from './AgentRoster';
import { mergeAgentRailActivity } from './agentRailHelpers';
import { formatAgentPurpose } from './types';
import type { AgentProfile } from '../../types';

const makeAgent = (overrides: Partial<AgentProfile> = {}): AgentProfile => ({
  id: 'agent-1',
  name: 'Builder',
  engine: 'claude',
  purpose: 'Build features',
  avatar: null,
  createdAtUnixMs: 1000,
  pinned: false,
  order: 0,
  ...overrides,
});

describe('AgentRoster live activity indicators', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('displays running count and needs-you badges from railActivity', () => {
    const agents = [
      makeAgent({ id: 'agent-run', name: 'Runner', pinned: true }),
      makeAgent({ id: 'agent-wait', name: 'Waiter', pinned: false }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        railActivity={{
          'agent-run': { runningCount: 3, needsYou: false, atUnixMs: 2000 },
          'agent-wait': { runningCount: 0, needsYou: true, atUnixMs: 2000 },
        }}
      />
    );

    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
  });

  it('preserves active agentActivity when railActivity reports idle zeros', () => {
    const agents = [makeAgent({ id: 'agent-1', name: 'Builder' })];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId="agent-1"
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        agentActivity={{
          'agent-1': { runningCount: 2, needsYou: false, atUnixMs: 3000 },
        }}
        railActivity={{
          'agent-1': { runningCount: 0, needsYou: false, atUnixMs: 2500 },
        }}
      />
    );

    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('renders minimal AgentStatusIndicator without clobbering avatar state when autonomous sources run', () => {
    const agents = [makeAgent({ id: 'agent-auto', name: 'AutoPilot Specialist' })];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        agentActivity={{
          'agent-auto': {
            runningCount: 1,
            needsYou: false,
            atUnixMs: 4000,
            runningSources: ['autopilot', 'playbook'],
          },
        }}
      />
    );

    expect(screen.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'running');
    expect(screen.getByText('1')).toBeInTheDocument();
  });

  it('strips Operating Contract markdown headings like ## Job from agent sidebar subtitles', () => {
    const shipGuard = makeAgent({
      id: 'ship-guard',
      name: 'Ship Guard',
      engine: 'antigravity',
      purpose:
        '## Job\r\nPrepare safe, reviewable Conventional Commit slices and verify gates.\r\n\r\n## Sources\r\n- AGENTS.md',
    });

    expect(formatAgentPurpose(shipGuard)).toBe(
      'Prepare safe, reviewable Conventional Commit slices and verify gates.'
    );
  });

  it('renders usage-limit pause badge, hover summary, and collapsible child run rows', () => {
    const onSelectThread = vi.fn();
    const agents = [
      makeAgent({ id: 'agent-limit', name: 'Quota Agent' }),
      makeAgent({ id: 'agent-parent', name: 'Lead Agent' }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        onSelectThread={onSelectThread}
        railActivity={{
          'agent-limit': {
            runningCount: 0,
            usageLimited: true,
            usageLimitReason: 'Daily token cap reached',
            activeItemCount: 2,
          },
          'agent-parent': {
            runningCount: 1,
            needsYouCount: 1,
            activeItemCount: 3,
            childRuns: [
              { id: 'run-1', title: 'Audit API schema', status: 'running', threadId: 'thread-child-1' },
            ],
          },
        }}
      />
    );

    const limitBadge = screen.getByTestId('agent-usage-limit-badge');
    expect(limitBadge).toHaveTextContent('Paused');
    expect(limitBadge).toHaveAttribute('title', 'Daily token cap reached');
    expect(screen.getByText('Daily token cap reached · 2 active items')).toBeInTheDocument();
    expect(screen.getByText('1 running · 1 needs you · 3 active items')).toBeInTheDocument();

    expect(screen.queryByText('Audit API schema')).not.toBeInTheDocument();
    const toggleBtn = screen.getByRole('button', { name: 'Toggle child runs for Lead Agent' });
    expect(toggleBtn).toHaveClass('entity-row__children-toggle--running');
    expect(toggleBtn).toHaveTextContent('1');
    expect(toggleBtn.querySelector('[data-testid="agent-status-indicator"]')).not.toBeNull();
    expect(screen.queryAllByTestId('agent-status-indicator')).toHaveLength(1);
    fireEvent.click(toggleBtn);
    expect(screen.getByText('Audit API schema')).toBeInTheDocument();
    expect(screen.getByText('running')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Audit API schema'));
    expect(onSelectThread).toHaveBeenCalledWith('thread-child-1');
  });

  it('renders Pinned and Agents count badges and collapsible Group Rooms with + New and room selection', () => {
    const onSelectGroupRoom = vi.fn();
    const onNewGroupRoom = vi.fn();
    const agents = [
      makeAgent({ id: 'a-pin', name: 'Pinned Lead', pinned: true }),
      makeAgent({ id: 'a-1', name: 'Coder', pinned: false }),
      makeAgent({ id: 'a-2', name: 'Reviewer', pinned: false }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        groupRooms={[
          { id: 'room-1', name: 'Architecture Sync', memberAgentIds: ['a-pin', 'a-1', 'a-2'] },
          { id: 'room-2', name: 'QA Sweep', memberAgentIds: ['a-2'] },
        ]}
        selectedGroupId="room-1"
        onSelectGroupRoom={onSelectGroupRoom}
        onNewGroupRoom={onNewGroupRoom}
      />
    );

    expect(screen.getByTestId('agent-pinned-count')).toHaveTextContent('1');
    expect(screen.getByTestId('agent-unpinned-count')).toHaveTextContent('2');
    expect(screen.getByTestId('agent-group-rooms-count')).toHaveTextContent('2');

    const newRoomBtn = screen.getByRole('button', { name: /\+ New/i });
    fireEvent.click(newRoomBtn);
    expect(onNewGroupRoom).toHaveBeenCalledTimes(1);

    const archRoomBtn = screen.getByRole('button', { name: /Architecture Sync/i });
    expect(archRoomBtn).toHaveAttribute('aria-current', 'page');
    expect(archRoomBtn).toHaveTextContent('3 members');
    fireEvent.click(archRoomBtn);
    expect(onSelectGroupRoom).toHaveBeenCalledWith('room-1');

    const qaRoomBtn = screen.getByRole('button', { name: /QA Sweep/i });
    fireEvent.click(qaRoomBtn);
    expect(onSelectGroupRoom).toHaveBeenCalledWith('room-2');

    // Collapsing Group Rooms hides room rows
    const toggleRooms = screen.getByRole('button', { name: /Group Rooms/i });
    expect(toggleRooms).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggleRooms);
    expect(toggleRooms).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Architecture Sync')).not.toBeInTheDocument();
  });

  it('shows pendingSuggestionsCount badge and hover summary when not superseded, and preserves it in mergeAgentRailActivity', () => {
    const agents = [
      makeAgent({ id: 'agent-prop', name: 'Proposer' }),
      makeAgent({ id: 'agent-wait', name: 'Waiter' }),
      makeAgent({ id: 'agent-run', name: 'Runner' }),
    ];

    const merged = mergeAgentRailActivity(
      { 'agent-prop': { pendingSuggestionsCount: 1 } },
      { 'agent-prop': { pendingSuggestionsCount: 3 } },
    );
    expect(merged['agent-prop']?.pendingSuggestionsCount).toBe(3);

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        railActivity={{
          'agent-prop': { runningCount: 0, needsYou: false, pendingSuggestionsCount: 2 },
          'agent-wait': { runningCount: 0, needsYou: true, pendingSuggestionsCount: 4 },
          'agent-run': { runningCount: 1, needsYou: false, pendingSuggestionsCount: 5 },
        }}
      />
    );

    const badges = screen.getAllByTestId('agent-roster-suggestions-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent('2 new');
    expect(screen.getByText('2 proposals')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
  });

  it('prioritizes sensitive approval badges with module hover summary above passive proposals and merges them cleanly', () => {
    const merged = mergeAgentRailActivity(
      {
        'agent-sec': {
          sensitiveApprovalCount: 1,
          sensitiveModules: ['Swarm'],
        },
      },
      {
        'agent-sec': {
          sensitiveApprovalCount: 2,
          sensitiveModules: ['Chat'],
          pendingSuggestionsCount: 3,
        },
      },
    );
    expect(merged['agent-sec']?.sensitiveApprovalCount).toBe(2);
    expect(merged['agent-sec']?.sensitiveModules).toEqual(['Swarm', 'Chat']);

    const agents = [
      makeAgent({ id: 'agent-swarm', name: 'Swarm Guard' }),
      makeAgent({ id: 'agent-multi', name: 'Multi Guard' }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        railActivity={{
          'agent-swarm': {
            runningCount: 0,
            needsYou: true,
            needsYouCount: 1,
            sensitiveApprovalCount: 1,
            sensitiveModules: ['Swarm'],
            pendingSuggestionsCount: 4,
          },
          'agent-multi': {
            runningCount: 0,
            needsYou: true,
            needsYouCount: 3,
            sensitiveApprovalCount: 2,
            sensitiveModules: ['Swarm', 'Chat'],
          },
        }}
      />,
    );

    const approvalBadges = screen.getAllByTestId('agent-roster-approval-badge');
    expect(approvalBadges).toHaveLength(2);
    expect(approvalBadges[0]).toHaveTextContent('Approval');
    expect(approvalBadges[0]).toHaveAttribute('title', '1 sensitive approval · Swarm');
    expect(approvalBadges[1]).toHaveTextContent('Approval (2)');
    expect(screen.getByText(/1 sensitive approval · Swarm/)).toBeInTheDocument();
    expect(screen.getByText(/2 sensitive approvals · Swarm, Chat/)).toBeInTheDocument();
    expect(screen.queryByTestId('agent-roster-suggestions-badge')).not.toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
  });

  it('renders green unread dot alongside proposals for idle unread agents and hides it while running', () => {
    const agents = [
      makeAgent({ id: 'agent-unread', name: 'Product Owner' }),
      makeAgent({ id: 'agent-running-unread', name: 'Ship Guard' }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        railActivity={{
          'agent-unread': {
            runningCount: 0,
            needsYou: false,
            unreadCount: 2,
            pendingSuggestionsCount: 1,
          },
          'agent-running-unread': {
            runningCount: 1,
            needsYou: false,
            unreadCount: 3,
          },
        }}
      />,
    );

    const dots = screen.getAllByTestId('agent-roster-unread-dot');
    expect(dots).toHaveLength(1);
    expect(dots[0]).toHaveAttribute('title', '2 unread replies');
    expect(screen.getByTestId('agent-roster-suggestions-badge')).toHaveTextContent('1 new');
    expect(screen.getByText(/2 unread replies/)).toBeInTheDocument();
  });

  it('switches AgentRoster labels, status badges, and hover summaries live between en and es', () => {
    const agents = [
      makeAgent({ id: 'a-pin', name: 'Pinned Lead', pinned: true }),
      makeAgent({ id: 'a-wait', name: 'Waiter', pinned: false }),
      makeAgent({ id: 'a-unread', name: 'Reader', pinned: false }),
    ];

    render(
      <AgentRoster
        agents={agents}
        selectedAgentId={null}
        onSelectAgent={vi.fn()}
        onNewAgent={vi.fn()}
        groupRooms={[{ id: 'r-1', name: 'Core Sync', memberAgentIds: ['a-pin'] }]}
        onNewGroupRoom={vi.fn()}
        railActivity={{
          'a-wait': { runningCount: 0, needsYou: true },
          'a-unread': { runningCount: 0, unreadCount: 2, pendingSuggestionsCount: 1 },
        }}
      />
    );

    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Agents')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
    expect(screen.getByText('Group Rooms')).toBeInTheDocument();
    expect(screen.getByTestId('agent-roster-unread-dot')).toHaveAttribute('title', '2 unread replies');
    expect(screen.getByTestId('agent-roster-suggestions-badge')).toHaveTextContent('1 new');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Fijados')).toBeInTheDocument();
    expect(screen.getByText('Agentes')).toBeInTheDocument();
    expect(screen.getByText('Requiere tu atención')).toBeInTheDocument();
    expect(screen.getByText('Salas grupales')).toBeInTheDocument();
    expect(screen.getByTestId('agent-roster-unread-dot')).toHaveAttribute('title', '2 respuestas sin leer');
    expect(screen.getByTestId('agent-roster-suggestions-badge')).toHaveTextContent('1 nueva');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Needs you')).toBeInTheDocument();
  });
});
