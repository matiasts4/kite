import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SwarmBoardInspector } from './SwarmBoardInspector';
import type { SubagentRun, SwarmState } from '../../../types';

const listChatProviderModelsMock = vi.fn(async (..._args: unknown[]) => ({
  models: [] as Array<{ id: string; label?: string }>,
}));

vi.mock('../../../lib/ipc/chat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/chat')>();
  return {
    ...actual,
    listChatProviderModels: (...args: Parameters<typeof actual.listChatProviderModels>) =>
      listChatProviderModelsMock(...args),
  };
});

const sampleSwarm: SwarmState = {
  swarmId: 'swarm-42',
  title: 'Checkout Swarm',
  members: [
    {
      name: 'parser',
      role: 'API Parser',
      model: 'gemini-2.5-flash',
      provider: 'gemini',
      workspaceMode: 'share',
      state: 'working',
      currentActivity: 'Running Vitest on checkout.ts',
      subagentId: 'sub-parser',
      channels: ['main', 'api'],
    },
    {
      name: 'reviewer',
      role: 'Security Reviewer',
      model: 'grok-3-mini',
      provider: 'grok',
      workspaceMode: 'branch',
      state: 'waiting',
      subagentId: 'sub-reviewer',
      channels: ['main'],
    },
    {
      name: 'docs',
      role: 'Docs Writer',
      model: 'claude-3-5-haiku',
      provider: 'claude',
      workspaceMode: 'inherit',
      state: 'stopped',
      channels: ['main', 'docs'],
    },
    {
      name: 'monitor',
      role: 'Swarm Monitor',
      model: 'gemini-2.5-flash',
      provider: 'gemini',
      workspaceMode: 'inherit',
      state: 'killed',
      channels: ['main'],
    },
  ],
  channels: [
    { name: 'main', topic: 'Main coordination' },
    { name: 'api', topic: 'API schema channel' },
    { name: 'docs', topic: 'Documentation channel' },
  ],
  posts: [
    {
      seq: 1,
      author: 'coordinator',
      channel: 'main',
      text: '@parser please parse schema first',
      mentions: ['parser'],
      createdAtUnixMs: 1_700_000_001_000,
    },
    {
      seq: 2,
      author: 'parser',
      channel: 'api',
      text: 'Parsed routes, handing to @reviewer (see #1)',
      mentions: ['reviewer'],
      createdAtUnixMs: 1_700_000_004_000,
    },
    {
      seq: 3,
      author: 'monitor',
      channel: 'main',
      text: '[stall] checking @docs progress from #2',
      mentions: ['docs'],
      createdAtUnixMs: 1_700_000_008_000,
    },
  ],
};

describe('SwarmBoardInspector', () => {
  beforeEach(() => {
    listChatProviderModelsMock.mockReset();
    listChatProviderModelsMock.mockResolvedValue({ models: [] });
  });

  it('renders Board Feed with channel filters, #seq pills, and clickable @mention pills', () => {
    const onInspectWorker = vi.fn();
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={onInspectWorker}
      />,
    );

    expect(screen.getByText('Checkout Swarm')).toBeInTheDocument();
    expect(screen.getByText(/Coordinator: Opus 4\.6/i)).toBeInTheDocument();

    // All posts initially visible
    expect(screen.getByTestId('swarm-post-1')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-post-2')).toBeInTheDocument();

    // Filter by #api channel
    fireEvent.click(screen.getByRole('button', { name: '#api' }));
    expect(screen.queryByTestId('swarm-post-1')).toBeNull();
    expect(screen.getByTestId('swarm-post-2')).toBeInTheDocument();

    // Reset filter to All
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByTestId('swarm-post-1')).toBeInTheDocument();

    // Click #1 sequence pill -> scrolls post #1 into view
    fireEvent.click(screen.getByRole('button', { name: '#1' }));
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Click @reviewer mention pill -> opens worker stream
    fireEvent.click(screen.getAllByRole('button', { name: '@reviewer' })[0]);
    expect(onInspectWorker).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'reviewer' }),
    );
  });

  it('renders Roster with all 4 state badges, workspace modes, model badges, and Activity Graph edges', () => {
    const onInspectWorker = vi.fn();

    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={onInspectWorker}
      />,
    );

    // Switch to Roster
    fireEvent.click(screen.getByRole('tab', { name: /Roster \(4\)/i }));

    expect(screen.getByText(/Running Vitest on checkout\.ts/i)).toBeInTheDocument();
    expect(screen.getByText(/Sleeping on board \(0 tokens\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Stopped \(wakes on @mention\)/i)).toBeInTheDocument();
    expect(screen.getByText('Killed')).toBeInTheDocument();
    expect(screen.getByText('share')).toBeInTheDocument();
    expect(screen.getByText('branch')).toBeInTheDocument();

    // Inspect @parser stream
    fireEvent.click(screen.getByRole('button', { name: /Inspect @parser/i }));
    expect(onInspectWorker).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'parser' }),
    );

    // Switch to Activity Graph
    fireEvent.click(screen.getByRole('tab', { name: /Activity Graph/i }));
    const graph = screen.getByTestId('swarm-activity-graph');
    expect(graph).toBeInTheDocument();
    expect(graph.textContent).toContain('Coordinator');
    expect(graph.textContent).toContain('@parser');
    expect(graph.textContent).toContain('stall');
  });

  it('supports posting to the board composer, switching a worker model, and killing a worker', async () => {
    const onInspectWorker = vi.fn();
    const onPostMessage = vi.fn().mockResolvedValue(undefined);
    const onSwitchModel = vi.fn().mockResolvedValue(undefined);
    const onKillWorker = vi.fn().mockResolvedValue(undefined);

    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={onInspectWorker}
        onPostMessage={onPostMessage}
        onSwitchModel={onSwitchModel}
        onKillWorker={onKillWorker}
      />,
    );

    const input = screen.getByPlaceholderText(/Post @worker or @all/i);
    fireEvent.change(input, { target: { value: '@reviewer check token validation' } });
    fireEvent.submit(screen.getByTestId('swarm-board-composer'));
    await waitFor(() => {
      expect(onPostMessage).toHaveBeenCalledWith('@reviewer check token validation', 'main');
    });

    fireEvent.click(screen.getByRole('tab', { name: /Roster \(4\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Switch model for @reviewer/i }));
    const modelInput = screen.getByLabelText(/Target model for @reviewer/i);
    fireEvent.change(modelInput, { target: { value: 'grok-4' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply switch for @reviewer/i }));
    await waitFor(() => {
      expect(onSwitchModel).toHaveBeenCalledWith('reviewer', 'grok-4', 'grok');
    });

    fireEvent.click(screen.getByRole('button', { name: /Kill @parser/i }));
    await waitFor(() => {
      expect(onKillWorker).toHaveBeenCalledWith('parser');
    });
  });

  it('uses SelectMenu for channel and provider selection and wires @coordinator/@all targets', async () => {
    const onInspectWorker = vi.fn();
    const onPostMessage = vi.fn().mockResolvedValue(undefined);
    const onSwitchModel = vi.fn().mockResolvedValue(undefined);
    const swarmWithBroadcast: SwarmState = {
      ...sampleSwarm,
      posts: [
        ...sampleSwarm.posts,
        {
          seq: 4,
          author: 'parser',
          channel: 'api',
          text: 'Status update for @coordinator and @all',
          mentions: ['coordinator', 'all'],
          createdAtUnixMs: 1_700_000_010_000,
        },
      ],
    };

    render(
      <SwarmBoardInspector
        swarmState={swarmWithBroadcast}
        parentModelLabel="Opus 4.6"
        onInspectWorker={onInspectWorker}
        onPostMessage={onPostMessage}
        onSwitchModel={onSwitchModel}
      />,
    );

    // Filter to #api channel first
    fireEvent.click(screen.getByRole('button', { name: '#api' }));

    // Clicking inline @all mention pill resets filter to All, focuses composer, and seeds @all
    const mentionGroup = screen.getByRole('group', { name: /Quick mention targets/i });
    const inlineAllPills = screen.getAllByRole('button', { name: '@all' });
    const inlineAll = inlineAllPills.find((btn) => !mentionGroup.contains(btn))!;
    fireEvent.click(inlineAll);

    const input = screen.getByPlaceholderText(/Post @worker or @all/i) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('@all ');
    expect(screen.getByTestId('swarm-post-1')).toBeInTheDocument();

    // Quick-target @coordinator button prepends @coordinator target
    const quickCoordinator = screen
      .getAllByRole('button', { name: '@coordinator' })
      .find((btn) => mentionGroup.contains(btn))!;
    fireEvent.click(quickCoordinator);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('@coordinator @all ');

    // Choose #api channel using SelectMenu combobox
    fireEvent.click(screen.getByRole('combobox', { name: /Target swarm channel/i }));
    fireEvent.click(screen.getByRole('option', { name: '#api' }));
    fireEvent.submit(screen.getByTestId('swarm-board-composer'));
    await waitFor(() => {
      expect(onPostMessage).toHaveBeenCalledWith('@coordinator @all', 'api');
    });

    // Switch to Roster and choose target provider via SelectMenu
    fireEvent.click(screen.getByRole('tab', { name: /Roster \(4\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Switch model for @reviewer/i }));
    fireEvent.click(screen.getByRole('combobox', { name: /Target provider for @reviewer/i }));
    fireEvent.click(screen.getByRole('option', { name: /antigravity/i }));
    fireEvent.change(screen.getByLabelText(/Target model for @reviewer/i), {
      target: { value: 'gemini-3-pro' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Apply switch for @reviewer/i }));
    await waitFor(() => {
      expect(onSwitchModel).toHaveBeenCalledWith('reviewer', 'gemini-3-pro', 'antigravity');
    });
  });

  it('renders interactive SVG topology graph with Bezier edges, baton/stall markers, and clickable worker nodes', () => {
    const onInspectWorker = vi.fn();

    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        parentProvider="claude"
        onInspectWorker={onInspectWorker}
      />,
    );

    // Compact overview header shows worker ratio and Coordinator brand mark
    expect(screen.getByText('1/4 working')).toBeInTheDocument();
    expect(document.querySelector('.swarm-board__title-meta .brand-logo')).not.toBeNull();

    // Feed shows author tones and reply/stall left accents
    expect(screen.getByTestId('swarm-post-1').className).toContain('swarm-author-tone--0');
    expect(screen.getByTestId('swarm-post-2').className).toContain('swarm-post-card--reply');
    expect(screen.getByTestId('swarm-post-3').className).toContain('swarm-post-card--stall');

    // Switch to Activity Graph and inspect interactive SVG topology
    fireEvent.click(screen.getByRole('tab', { name: /Activity Graph/i }));
    const svg = screen.getByTestId('swarm-topology-svg');
    expect(svg).toBeInTheDocument();

    // Cubic Bezier edges connecting Coordinator and Workers
    const paths = svg.querySelectorAll('.swarm-graph__svg-edges path');
    expect(paths.length).toBeGreaterThanOrEqual(3);
    for (const path of Array.from(paths)) {
      expect(path.getAttribute('d')).toMatch(/^M .+ C .+/);
    }

    // Coordinator and worker nodes appear inside SVG with stall/baton badges
    expect(screen.getByTestId('swarm-topology-coordinator').textContent).toContain('Coordinator');
    const parserNode = screen.getByTestId('swarm-topology-node-parser');
    expect(parserNode).toHaveTextContent('@parser');
    expect(parserNode).toHaveTextContent('baton');

    const docsNode = screen.getByTestId('swarm-topology-node-docs');
    expect(docsNode).toHaveTextContent('stall');

    // Click and keyboard-activate worker nodes in topology SVG
    fireEvent.click(parserNode);
    expect(onInspectWorker).toHaveBeenCalledWith(expect.objectContaining({ name: 'parser' }));

    const reviewerNode = screen.getByTestId('swarm-topology-node-reviewer');
    fireEvent.keyDown(reviewerNode, { key: 'Enter' });
    expect(onInspectWorker).toHaveBeenCalledWith(expect.objectContaining({ name: 'reviewer' }));
  });

  it('renders SubagentRoleIcon, BrandLogo, step counts, and lazy model catalog quick-pick chips in Roster', async () => {
    const onInspectWorker = vi.fn();
    listChatProviderModelsMock.mockResolvedValue({
      models: [
        { id: 'grok-4', label: 'Grok 4' },
        { id: 'grok-3-mini', label: 'Grok 3 Mini' },
      ],
    });

    const subagentRuns: SubagentRun[] = [
      {
        subagentId: 'sub-parser',
        parentThreadId: 'thread-main',
        parentToolCallId: 'call-parser',
        role: 'API Parser',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        workspaceMode: 'share',
        status: 'running',
        swarmMemberName: 'parser',
        stepCount: 4,
        items: [],
        startedAtUnixMs: 1_700_000_000_000,
        updatedAtUnixMs: 1_700_000_005_000,
      },
    ];

    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        subagentRuns={subagentRuns}
        onInspectWorker={onInspectWorker}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /Roster \(4\)/i }));

    // Role icons, BrandLogos, and step count telemetry are present
    const roleIcons = document.querySelectorAll('.swarm-roster-card [data-testid="subagent-role-icon"]');
    expect(roleIcons).toHaveLength(4);
    const brandLogos = document.querySelectorAll('.swarm-roster-card .brand-logo, .swarm-roster-card .brand-logo-pair');
    expect(brandLogos.length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText('4 steps')).toBeInTheDocument();

    // Open model switcher on @reviewer -> lazily loads provider models and populates input on chip click
    fireEvent.click(screen.getByRole('button', { name: /Switch model for @reviewer/i }));
    await waitFor(() => {
      expect(listChatProviderModelsMock).toHaveBeenCalledWith('grok');
      expect(screen.getByRole('button', { name: 'Grok 4' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Grok 4' }));
    const modelInput = screen.getByLabelText(/Target model for @reviewer/i) as HTMLInputElement;
    expect(modelInput.value).toBe('grok-4');
  });
});
