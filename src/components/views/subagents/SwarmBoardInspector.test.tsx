import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { SwarmBoardInspector } from './SwarmBoardInspector';
import { formatCompactSwarmActivity } from './SwarmRosterTab';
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
    resetAppLocaleForTests();
    listChatProviderModelsMock.mockReset();
    listChatProviderModelsMock.mockResolvedValue({ models: [] });
  });

  afterEach(() => {
    resetAppLocaleForTests();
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
    expect(screen.getByTestId('swarm-board-status')).toHaveTextContent('Live');
    expect(screen.getByTestId('swarm-board-status')).toHaveTextContent('1 active');

    // Defaults to Graph (Pack Territory) view on open (S17)
    expect(screen.getByTestId('swarm-tab-graph')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('swarm-activity-graph')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();

    // Switch to Board Feed and verify channel filters, #seq pills, and @mention pills
    fireEvent.click(screen.getByTestId('swarm-tab-feed'));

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

    // Switch to Members
    fireEvent.click(screen.getByTestId('swarm-tab-members'));

    expect(screen.getByText(/Running Vitest on checkout\.ts/i)).toBeInTheDocument();
    expect(screen.getByText(/Sleeping on board \(0 tokens\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Stopped \(wakes on @mention\)/i)).toBeInTheDocument();
    // Killed members are hidden by default until Show killed (1) is toggled (S11)
    expect(screen.queryByText('Killed')).toBeNull();
    fireEvent.click(screen.getByTestId('swarm-members-show-killed'));
    expect(screen.getByText('Killed')).toBeInTheDocument();
    expect(screen.getByText('share')).toBeInTheDocument();
    expect(screen.getByText('branch')).toBeInTheDocument();

    // Inspect @parser stream
    fireEvent.click(screen.getByRole('button', { name: /Inspect @parser/i }));
    expect(onInspectWorker).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'parser' }),
    );

    // Switch to Graph (defaults to Pack Territory, then switch to Mentions for stall edge markers)
    fireEvent.click(screen.getByTestId('swarm-tab-graph'));
    const graph = screen.getByTestId('swarm-activity-graph');
    expect(graph).toBeInTheDocument();
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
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

    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    const input = screen.getByPlaceholderText(/Post @worker or @all/i);
    fireEvent.change(input, { target: { value: '@reviewer check token validation' } });
    fireEvent.submit(screen.getByTestId('swarm-board-composer'));
    await waitFor(() => {
      expect(onPostMessage).toHaveBeenCalledWith('@reviewer check token validation', 'main');
    });

    fireEvent.click(screen.getByTestId('swarm-tab-members'));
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

    // Switch to Board Feed and filter to #api channel first
    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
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

    // Switch to Members and choose target provider via SelectMenu
    fireEvent.click(screen.getByTestId('swarm-tab-members'));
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

    // Compact minimalist header shows Live indicator and active count without bulky header avatars
    expect(screen.getByTestId('swarm-board-status')).toHaveTextContent('Live');
    expect(screen.getByTestId('swarm-board-status')).toHaveTextContent('1 active');
    expect(document.querySelector('.swarm-board__overview [data-testid="pack-character-avatar"]')).toBeNull();

    // Feed shows author tones and reply/stall left accents
    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    expect(screen.getByTestId('swarm-post-1').className).toContain('swarm-author-tone--0');
    expect(screen.getByTestId('swarm-post-2').className).toContain('swarm-post-card--reply');
    expect(screen.getByTestId('swarm-post-3').className).toContain('swarm-post-card--stall');

    // Switch to Graph (Pack Territory default) then Mentions to inspect interactive SVG topology
    fireEvent.click(screen.getByTestId('swarm-tab-graph'));
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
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

  it('renders single frameless floating PackPoseFigure per Member card without triple icons, preserving BrandLogo, step counts, and model chips', async () => {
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

    fireEvent.click(screen.getByTestId('swarm-tab-members'));
    fireEvent.click(screen.getByTestId('swarm-members-show-killed'));

    // Single frameless PackPoseFigure per card (no redundant bust avatar or role icon clutter)
    const rosterCards = document.querySelectorAll('.swarm-roster-card');
    expect(rosterCards).toHaveLength(4);
    for (const card of Array.from(rosterCards)) {
      const poses = card.querySelectorAll('[data-testid="pack-pose-figure"]');
      expect(poses).toHaveLength(1);
      expect(poses[0]).toHaveAttribute('data-pack-variant', 'floating');
      expect(card.querySelector('[data-testid="pack-character-avatar"]')).toBeNull();
      expect(card.querySelector('[data-testid="subagent-role-icon"]')).toBeNull();
    }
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

  it('renders Overview tab (narrator status, system attention, plain/html toggle, feedback), Board search/unread/channels, Graph replay, and Raw tab (S9-S12)', async () => {
    const onInspectWorker = vi.fn();
    const onMarkRead = vi.fn().mockResolvedValue(undefined);
    const onCreateChannel = vi.fn().mockResolvedValue(undefined);
    const richSwarm: SwarmState = {
      ...sampleSwarm,
      engine: 'kite',
      humanLastReadSeq: 1,
      viewJson: {
        version: 1,
        as_of_seq: 3,
        headline: 'Checkout parser verified; docs pending',
        phase: { label: 'Verification', index: 2, total: 3 },
        attention: [
          {
            id: 'att-1',
            kind: 'review',
            severity: 'high',
            title: 'Approve schema change',
            why: 'Parser finished routes',
            refs: [{ seq: 2 }],
            actions: [{ type: 'board_post', target: '2', label: 'Inspect #2' }],
          },
        ],
        workstreams: [
          {
            id: 'ws-1',
            title: 'API Parser',
            owners: ['parser'],
            state: 'done',
            note: 'Tests green',
            refs: [{ seq: 2 }],
          },
        ],
        milestones: [{ id: 'm-1', text: 'Routes parsed', refs: [{ seq: 2 }] }],
        risks: [{ id: 'r-1', text: 'Docs worker stalled', refs: [{ seq: 3 }] }],
        feedback_ack: { through_seq: 3, text: 'Noted compact layout preference' },
      },
      viewHtml: '<div>Custom narrator overview</div>',
      systemAttention: [
        {
          id: 'sys-1',
          kind: 'quota',
          member: 'docs',
          text: 'Rate limited (429)',
          detail: 'RESOURCE_EXHAUSTED',
        },
      ],
      members: [
        ...sampleSwarm.members,
        {
          name: 'narrator',
          role: 'Swarm Narrator',
          systemRole: 'narrator',
          provider: 'antigravity',
          model: 'gemini-4-hydrogen',
          state: 'waiting',
          channels: ['main'],
          lastReadSeq: 3,
          childThreadId: 'thread-narrator-1',
        },
      ],
    };

    render(
      <SwarmBoardInspector
        swarmState={richSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={onInspectWorker}
        onMarkRead={onMarkRead}
        onCreateChannel={onCreateChannel}
      />,
    );

    // Defaults to Graph tab even when rich viewJson / systemAttention exists (S17)
    expect(screen.getByTestId('swarm-tab-graph')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('swarm-activity-graph')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-tab-badge-overview')).toHaveTextContent('2');

    // Switch to Overview tab and inspect narrator status, system attention, and iframe/plain toggle
    fireEvent.click(screen.getByTestId('swarm-tab-overview'));
    expect(screen.getByTestId('swarm-overview-status')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-overview-system')).toHaveTextContent('Rate limited (429)');
    expect(screen.getByTestId('swarm-overview-iframe')).toBeInTheDocument();

    // Toggle to Plain view and inspect structured overview sections
    fireEvent.click(screen.getByTestId('swarm-overview-plain-toggle'));
    expect(screen.getByText('Checkout parser verified; docs pending')).toBeInTheDocument();
    expect(screen.getByText('Approve schema change')).toBeInTheDocument();
    expect(screen.getByText('Docs worker stalled')).toBeInTheDocument();

    // Switch to Board Feed: verify unread divider, search filter, Mark read, and channel creation
    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    expect(screen.getByTestId('swarm-board-unread-divider')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('swarm-board-mark-read'));
    await waitFor(() => expect(onMarkRead).toHaveBeenCalledWith(3));

    fireEvent.change(screen.getByTestId('swarm-board-search'), { target: { value: 'routes' } });
    expect(screen.getByTestId('swarm-post-2')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-post-1')).toBeNull();
    fireEvent.change(screen.getByTestId('swarm-board-search'), { target: { value: '' } });

    fireEvent.click(screen.getByTestId('swarm-board-new-channel-btn'));
    fireEvent.change(screen.getByLabelText('New channel name'), { target: { value: 'qa' } });
    fireEvent.submit(screen.getByTestId('swarm-board-new-channel-form'));
    await waitFor(() => expect(onCreateChannel).toHaveBeenCalledWith('qa', undefined));

    // Switch to Activity Graph: verify Pack default Replay controls, then Mentions-only Expand @all & Export GIF
    fireEvent.click(screen.getByTestId('swarm-tab-graph'));
    expect(screen.getByTestId('swarm-graph-controls')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-play-pause')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-hide-inactive')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
    expect(screen.getByTestId('swarm-graph-expand-all')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-export-gif')).toBeInTheDocument();

    // Switch to Raw tab: inspect members.json, board.jsonl, view.json
    fireEvent.click(screen.getByTestId('swarm-tab-raw'));
    expect(screen.getByTestId('swarm-raw-tab')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-raw-content').textContent).toContain('"parser"');
    fireEvent.click(screen.getByTestId('swarm-raw-tab-board'));
    expect(screen.getByTestId('swarm-raw-content').textContent).toContain('Parsed routes');
    fireEvent.click(screen.getByTestId('swarm-raw-tab-view'));
    expect(screen.getByTestId('swarm-raw-content').textContent).toContain('Checkout parser verified');
  });

  it('guards malformed viewJson, injects bridge into body-less html, opens file with candidate, and gates Open Thread by childThreadId', () => {
    const onInspectWorker = vi.fn();
    const selectThreadEvents: Array<{ threadId?: string; mode?: string }> = [];
    const filePreviewEvents: Array<{ candidate?: string }> = [];
    const onSelectThread = (event: Event) => {
      selectThreadEvents.push((event as CustomEvent<{ threadId?: string; mode?: string }>).detail);
    };
    const onOpenFile = (event: Event) => {
      filePreviewEvents.push((event as CustomEvent<{ candidate?: string }>).detail);
    };
    window.addEventListener('kite:select-thread', onSelectThread);
    window.addEventListener('kite:open-right-dock-file', onOpenFile);

    try {
      const edgeSwarm: SwarmState = {
        ...sampleSwarm,
        engine: 'kite',
        viewHtml: '<html><section>No closing body tag</section></html>',
        viewJson: {
          version: 1,
          as_of_seq: 3,
          headline: 'Resilient Overview',
          // Malformed non-array workstreams/milestones must not crash render
          workstreams: 'not-an-array' as unknown as [],
          milestones: 42 as unknown as [],
          attention: [
            {
              id: 'att-file',
              kind: 'review',
              severity: 'med',
              title: 'Inspect file diff',
              actions: [{ type: 'file', target: 'src/checkout.ts', label: 'Open checkout.ts' }],
            },
          ],
        },
        systemAttention: [
          {
            id: 'sys-thread',
            kind: 'quota',
            member: 'docs',
            childThreadId: 'thread-docs-99',
            text: 'Rate limited (429)',
          },
        ],
      };

      const subagentRuns: SubagentRun[] = [
        {
          subagentId: 'sub-parser',
          parentThreadId: 'thread-main',
          parentToolCallId: 'call-parser',
          childThreadId: 'thread-parser-77',
          role: 'API Parser',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          workspaceMode: 'share',
          status: 'running',
          swarmMemberName: 'parser',
          stepCount: 2,
          items: [],
          startedAtUnixMs: 1_700_000_000_000,
          updatedAtUnixMs: 1_700_000_005_000,
        },
      ];

      render(
        <SwarmBoardInspector
          swarmState={edgeSwarm}
          parentModelLabel="Opus 4.6"
          subagentRuns={subagentRuns}
          onInspectWorker={onInspectWorker}
        />,
      );

      // 1. Switch to Overview -> body-less <html> viewHtml still receives bridge script and host color-scheme inside srcDoc
      fireEvent.click(screen.getByTestId('swarm-tab-overview'));
      const iframe = screen.getByTestId('swarm-overview-iframe') as HTMLIFrameElement;
      const srcDoc = iframe.getAttribute('srcdoc') ?? '';
      expect(srcDoc).toContain('kite-swarm-overview');
      expect(srcDoc).toContain('<meta name="color-scheme" content="dark">');
      expect(srcDoc).toContain('color-scheme: dark');

      // 2. Clicking systemAttention Open for a member without subagentId dispatches kite:select-thread
      fireEvent.click(screen.getByTestId('swarm-system-open-docs'));
      expect(selectThreadEvents).toContainEqual(
        expect.objectContaining({ threadId: 'thread-docs-99' }),
      );

      // 3. Plain view renders safely despite malformed workstreams/milestones and file action passes { candidate }
      fireEvent.click(screen.getByTestId('swarm-overview-plain-toggle'));
      expect(screen.getByText('Resilient Overview')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Open checkout.ts' }));
      expect(filePreviewEvents).toContainEqual(
        expect.objectContaining({ candidate: 'src/checkout.ts' }),
      );

      // 4. Roster only renders Open Thread when member or matchedRun has childThreadId
      fireEvent.click(screen.getByTestId('swarm-tab-members'));
      expect(screen.queryByTestId('swarm-member-open-thread-reviewer')).toBeNull();
      expect(screen.queryByTestId('swarm-member-open-thread-docs')).toBeNull();
      const parserOpenThread = screen.getByTestId('swarm-member-open-thread-parser');
      fireEvent.click(parserOpenThread);
      expect(selectThreadEvents).toContainEqual(
        expect.objectContaining({ threadId: 'thread-parser-77' }),
      );
    } finally {
      window.removeEventListener('kite:select-thread', onSelectThread);
      window.removeEventListener('kite:open-right-dock-file', onOpenFile);
    }
  });

  it('renders animated Onboarding stage (swarm-onboarding) when a swarm starts with no worker posts or viewJson (S3)', () => {
    const startingSwarm: SwarmState = {
      swarmId: 'swarm-start-1',
      title: 'Fresh La Manada Swarm',
      members: [
        {
          name: 'tracker',
          role: 'Explore codebase',
          state: 'working',
          channels: ['main'],
        },
        {
          name: 'hunter',
          role: 'Implement changes',
          state: 'waiting',
          channels: ['main'],
        },
      ],
      channels: [{ name: 'main' }],
      posts: [
        {
          seq: 1,
          author: 'coordinator',
          channel: 'main',
          text: '@tracker map the auth module first',
          mentions: ['tracker'],
          createdAtUnixMs: 1_700_000_001_000,
        },
      ],
    };

    render(
      <SwarmBoardInspector
        swarmState={startingSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    // Defaults to Graph tab even while assembling (S17), with Onboarding stage intact under Overview
    expect(screen.getByTestId('swarm-tab-graph')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('swarm-tab-overview'));
    const onboarding = screen.getByTestId('swarm-onboarding');
    expect(onboarding).toBeInTheDocument();
    expect(onboarding).toHaveTextContent('Your pack is assembling');
    expect(onboarding).toHaveTextContent('Waiting for the first update');
    for (const fig of Array.from(onboarding.querySelectorAll('[data-testid="pack-pose-figure"]'))) {
      expect(fig).toHaveAttribute('data-pack-variant', 'floating');
    }
    expect(screen.getByTestId('swarm-pack-formation')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-tab-feed')).toHaveTextContent(/Board\s*1/);
    expect(screen.getByTestId('swarm-tab-members')).toHaveTextContent(/Members\s*2/);
  });

  it('renders Living Overview Pack Formation, interactive member filter toggle, and stall banner (S3)', () => {
    const stalledSwarm: SwarmState = {
      swarmId: 'swarm-stall-1',
      title: 'Auth Refactor Swarm',
      members: [
        {
          name: 'tracker',
          role: 'Explore auth middleware',
          state: 'waiting',
          channels: ['main'],
        },
        {
          name: 'hunter',
          role: 'Patch session guard',
          state: 'stopped',
          channels: ['main'],
        },
        {
          name: 'monitor',
          role: 'Swarm Monitor',
          systemRole: 'monitor',
          state: 'waiting',
          channels: ['main'],
        },
      ],
      channels: [{ name: 'main' }],
      posts: [
        {
          seq: 1,
          author: 'tracker',
          channel: 'main',
          text: 'Mapped auth middleware routes',
          mentions: [],
          createdAtUnixMs: 1_700_000_002_000,
        },
        {
          seq: 2,
          author: 'monitor',
          channel: 'main',
          text: '[stall] @hunter has not posted an update yet',
          mentions: ['hunter'],
          createdAtUnixMs: 1_700_000_006_000,
        },
      ],
    };

    render(
      <SwarmBoardInspector
        swarmState={stalledSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('swarm-tab-overview'));
    const stallBanner = screen.getByTestId('swarm-stall-banner');
    expect(stallBanner).toBeInTheDocument();
    expect(stallBanner).toHaveTextContent('@monitor flagged a stall');

    const formation = screen.getByTestId('swarm-pack-formation');
    expect(formation).toBeInTheDocument();
    expect(screen.getByText('Explore auth middleware')).toBeInTheDocument();
    expect(screen.getAllByText('Patch session guard').length).toBeGreaterThanOrEqual(1);

    // Toggle filter to @tracker -> hides @hunter's workstream; click again clears filter
    const trackerFilterBtn = formation.querySelector('.swarm-pack-tile__filter') as HTMLButtonElement;
    expect(trackerFilterBtn).not.toBeNull();
    fireEvent.click(trackerFilterBtn);
    expect(screen.queryByText('Patch session guard')).toBeNull();
    expect(screen.getByText('Explore auth middleware')).toBeInTheDocument();

    fireEvent.click(trackerFilterBtn);
    expect(screen.getAllByText('Patch session guard').length).toBeGreaterThanOrEqual(1);
  });

  it('renders searchable Members, minimalist underline tabs, frameless Pack poses across Overview & Members, and path-shortened shimmer activity (S10, S11)', () => {
    const longPathSwarm: SwarmState = {
      ...sampleSwarm,
      members: sampleSwarm.members.map((m) =>
        m.name === 'parser'
          ? {
              ...m,
              currentActivity:
                'File C:/Users/PC/Desktop/Proyectos/kite/src/components/views/chat/composer/CitationDraftEditor.tsx\nchecking imports',
            }
          : m,
      ),
    };

    render(
      <SwarmBoardInspector
        swarmState={longPathSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    // Minimalist header & monochrome underline tabs defaulting to Graph with keyboard navigation
    const overviewTab = screen.getByTestId('swarm-tab-overview');
    const feedTab = screen.getByTestId('swarm-tab-feed');
    const membersTab = screen.getByTestId('swarm-tab-members');
    const graphTab = screen.getByTestId('swarm-tab-graph');
    expect(graphTab).toHaveClass('swarm-board__tab--active');
    expect(feedTab).toHaveTextContent(/Board\s*3/);
    expect(membersTab).toHaveTextContent(/Members\s*3/);

    const tabList = screen.getByRole('tablist', { name: /Swarm views/i });
    fireEvent.keyDown(tabList, { key: 'Home' });
    expect(overviewTab).toHaveClass('swarm-board__tab--active');
    fireEvent.keyDown(tabList, { key: 'ArrowRight' });
    expect(feedTab).toHaveClass('swarm-board__tab--active');

    // Board Feed Pack avatars + pack-tone class
    expect(document.querySelectorAll('.swarm-post-card [data-testid="pack-character-avatar"]').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('swarm-post-2').className).toContain('pack-tone--');

    // Airy Overview: GOAL card, collapsible progress bar, Threads list, and frameless La Manada poses
    fireEvent.click(overviewTab);
    expect(screen.getByTestId('swarm-overview-goal')).toHaveTextContent('Goal');
    expect(screen.getByTestId('swarm-overview-progress')).toHaveTextContent('0 of 3 tasks done');
    expect(screen.getByTestId('swarm-overview-threads')).toHaveTextContent('Threads');
    const overviewPoses = document.querySelectorAll('[data-testid="swarm-pack-formation"] [data-testid="pack-pose-figure"]');
    expect(overviewPoses.length).toBeGreaterThanOrEqual(2);
    for (const fig of Array.from(overviewPoses)) {
      expect(fig).toHaveAttribute('data-pack-variant', 'floating');
    }

    // Members search + Alpha coordinator card + frameless Pack poses + path-shortened activity
    fireEvent.click(membersTab);
    expect(screen.getByTestId('swarm-member-card-coordinator')).toBeInTheDocument();
    const memberPoses = document.querySelectorAll('[data-testid="swarm-members-tab"] [data-testid="pack-pose-figure"]');
    expect(memberPoses.length).toBeGreaterThanOrEqual(2);
    for (const fig of Array.from(memberPoses)) {
      expect(fig).toHaveAttribute('data-pack-variant', 'floating');
    }
    expect(screen.getByTestId('swarm-member-activity-parser')).toHaveTextContent(
      'File …/composer/CitationDraftEditor.tsx checking imports',
    );

    const searchInput = screen.getByTestId('swarm-members-search');
    fireEvent.change(searchInput, { target: { value: 'sentinel' } });
    expect(screen.getByTestId('swarm-member-card-reviewer')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-member-card-parser')).toBeNull();

    fireEvent.change(searchInput, { target: { value: '' } });
    expect(screen.getByTestId('swarm-member-card-parser')).toBeInTheDocument();
  });

  it('formatCompactSwarmActivity shortens Windows and POSIX paths and normalizes multiline whitespace', () => {
    expect(
      formatCompactSwarmActivity(
        'File C:/Users/PC/Desktop/Proyectos/kite/src/components/views/chat/composer/CitationDraftEditor.tsx',
      ),
    ).toBe('File …/composer/CitationDraftEditor.tsx');
    expect(
      formatCompactSwarmActivity(
        'Editing   C:\\Users\\PC\\repo\\src\\lib\\packCharacters.ts\n  for   tests',
      ),
    ).toBe('Editing …/lib/packCharacters.ts for tests');
    expect(
      formatCompactSwarmActivity('Reading /Users/dev/workspace/kite/src/App.tsx'),
    ).toBe('Reading …/src/App.tsx');
    expect(formatCompactSwarmActivity('Running Vitest on checkout.ts')).toBe(
      'Running Vitest on checkout.ts',
    );
  });

  it('scopes Board composer strictly to Feed tab, marks [done]/[stall] badges, and keeps 16+ posts uncollapsed (S13, S14, S16)', () => {
    const sixteenPostsSwarm: SwarmState = {
      ...sampleSwarm,
      posts: Array.from({ length: 16 }, (_, idx) => {
        const seq = idx + 1;
        if (seq === 2) {
          return {
            seq,
            author: 'parser',
            channel: 'api',
            text: '[done] Schema parser completed and verified against #1',
            mentions: [],
            createdAtUnixMs: 1_700_000_000_000 + seq * 1_000,
          };
        }
        if (seq === 3) {
          return {
            seq,
            author: 'monitor',
            channel: 'main',
            text: '[stall] @docs awaiting handoff from #2',
            mentions: ['docs'],
            createdAtUnixMs: 1_700_000_000_000 + seq * 1_000,
          };
        }
        return {
          seq,
          author: seq % 2 === 0 ? 'parser' : 'coordinator',
          channel: 'main',
          text: `Update #${seq}: verifying swarm post layout and scroll integrity`,
          mentions: [],
          createdAtUnixMs: 1_700_000_000_000 + seq * 1_000,
        };
      }),
    };

    render(
      <SwarmBoardInspector
        swarmState={sixteenPostsSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    // Starts on Graph (composer hidden); switching to Board shows composer, all 16 posts, and [done]/[stall] badges
    expect(screen.queryByTestId('swarm-board-composer')).toBeNull();
    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    expect(screen.getByTestId('swarm-board-composer')).toBeInTheDocument();
    for (let seq = 1; seq <= 16; seq += 1) {
      expect(screen.getByTestId(`swarm-post-${seq}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId('swarm-post-2').className).toContain('swarm-post-card--done');
    expect(screen.getByTestId('swarm-post-done-2')).toHaveTextContent('done');
    expect(screen.getByTestId('swarm-post-stall-3')).toHaveTextContent('stall');

    // Context-aware composer stays hidden on Overview, Members, Graph, and Raw tabs (S14)
    for (const tabTestId of ['swarm-tab-overview', 'swarm-tab-members', 'swarm-tab-graph', 'swarm-tab-raw']) {
      fireEvent.click(screen.getByTestId(tabTestId));
      expect(screen.queryByTestId('swarm-board-composer')).toBeNull();
    }

    // Overview feedback form jumps back to Board and pre-fills the composer
    fireEvent.click(screen.getByTestId('swarm-tab-overview'));
    const feedbackInput = screen.getByPlaceholderText('Send feedback to @coordinator…');
    fireEvent.change(feedbackInput, { target: { value: 'Ship phase 2' } });
    fireEvent.submit(feedbackInput.closest('form')!);
    expect(screen.getByTestId('swarm-board-composer')).toBeInTheDocument();
    const boardInput = screen.getByPlaceholderText(/Post @worker or @all/i) as HTMLInputElement;
    expect(boardInput.value).toContain('@coordinator Ship phase 2');
  });

  it('pins Swarm Board Feed to the latest post via Jump to latest without re-pausing', () => {
    const { container } = render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    const feed = container.querySelector('.swarm-board__scroll') as HTMLDivElement | null;
    expect(feed).not.toBeNull();

    let scrollHeight = 1400;
    const clientHeight = 360;
    let scrollTop = 1040;
    Object.defineProperty(feed!, 'scrollHeight', { get: () => scrollHeight, configurable: true });
    Object.defineProperty(feed!, 'clientHeight', { get: () => clientHeight, configurable: true });
    Object.defineProperty(feed!, 'scrollTop', {
      get: () => scrollTop,
      set: (val: number) => {
        scrollTop = Math.min(val, Math.max(0, scrollHeight - clientHeight));
      },
      configurable: true,
    });

    // Scrolling up shows Jump to latest
    scrollTop = 100;
    fireEvent.scroll(feed!);
    const jumpBtn = screen.getByTestId('swarm-board-latest');
    expect(jumpBtn).toBeInTheDocument();

    // Clicking Jump to latest pins straight to bottom and hides the pill
    fireEvent.click(jumpBtn);
    expect(scrollTop).toBe(1040);
    expect(screen.queryByTestId('swarm-board-latest')).toBeNull();
  });

  it('switches SwarmBoardInspector tabs, feed composer, roster, and raw tab live between en and es', () => {
    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    expect(screen.getByTestId('swarm-tab-overview')).toHaveTextContent('Overview');
    expect(screen.getByTestId('swarm-tab-feed')).toHaveTextContent(/Board/);
    expect(screen.getByTestId('swarm-tab-members')).toHaveTextContent(/Members/);
    expect(screen.getByTestId('swarm-tab-graph')).toHaveTextContent('Graph');
    expect(screen.getByTestId('swarm-tab-raw')).toHaveTextContent('Raw');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('swarm-tab-overview')).toHaveTextContent('Resumen');
    expect(screen.getByTestId('swarm-tab-feed')).toHaveTextContent(/Tablero/);
    expect(screen.getByTestId('swarm-tab-members')).toHaveTextContent(/Miembros/);
    expect(screen.getByTestId('swarm-tab-graph')).toHaveTextContent('Grafo');
    expect(screen.getByTestId('swarm-tab-raw')).toHaveTextContent('Sin formato');

    fireEvent.click(screen.getByTestId('swarm-tab-feed'));
    expect(screen.getByRole('button', { name: 'Publicar' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('swarm-tab-raw'));
    expect(screen.getByTestId('swarm-raw-copy')).toHaveTextContent('Copiar');

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByTestId('swarm-raw-copy')).toHaveTextContent('Copy');
  });

  it('preserves @handle and Pack pills while showing mission title and functional role badge in Swarm roster', () => {
    const missionSwarm: SwarmState = {
      swarmId: 'swarm-mission-1',
      title: 'Naming Wave',
      members: [
        {
          name: 'hunter-1',
          role: 'hunter',
          title: 'Fix draft tab spinner',
          model: 'gemini-4-hydrogen',
          provider: 'antigravity',
          workspaceMode: 'share',
          state: 'working',
          channels: ['main'],
          brief: 'Investigate draft tab hydration spinner',
        },
        {
          name: 'sentinel-1',
          role: 'sentinel',
          model: 'gemini-4-hydrogen',
          provider: 'antigravity',
          workspaceMode: 'inherit',
          state: 'waiting',
          channels: ['main'],
          brief: 'Audit IPC handler permissions.',
        },
      ],
      channels: [{ name: 'main' }],
      posts: [],
    };

    render(
      <SwarmBoardInspector
        swarmState={missionSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('swarm-tab-members'));
    expect(screen.getByText('@hunter-1')).toBeInTheDocument();
    expect(screen.getByText('Fix draft tab spinner')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-member-functional-role-hunter-1')).toHaveTextContent('Implementer');

    expect(screen.getByText('@sentinel-1')).toBeInTheDocument();
    expect(screen.getByText('Audit IPC handler permissions')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-member-functional-role-sentinel-1')).toHaveTextContent('Reviewer');
  });

  it('shows total member count (21) instead of 0 when all 21 workers are killed/done', () => {
    const doneSwarm: SwarmState = {
      swarmId: 'swarm-done-21',
      title: 'Completed Wave',
      members: Array.from({ length: 21 }, (_, idx) => ({
        name: `worker-${idx + 1}`,
        role: 'hunter',
        state: 'killed',
        channels: ['main'],
      })),
      channels: [{ name: 'main' }],
      posts: [],
    };

    render(
      <SwarmBoardInspector
        swarmState={doneSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    expect(screen.getByTestId('swarm-tab-badge-members')).toHaveTextContent('21');
    expect(screen.getByTestId('swarm-tab-members')).toHaveTextContent(/Members\s*21/);
  });

  it('renders living spatial graph directly in the RightDock without companion detour or workbench takeover', () => {
    render(
      <SwarmBoardInspector
        swarmState={sampleSwarm}
        parentModelLabel="Opus 4.6"
        onInspectWorker={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('swarm-dock-companion')).toBeNull();
    expect(screen.queryByTestId('swarm-open-workbench-btn')).toBeNull();
    expect(screen.queryByTestId('swarm-workbench-topbar')).toBeNull();
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-peer-radar')).toBeNull();
  });
});
