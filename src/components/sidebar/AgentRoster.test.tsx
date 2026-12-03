import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AgentRoster } from './AgentRoster';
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
  afterEach(() => {
    cleanup();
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
});
