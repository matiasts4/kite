import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SwarmState } from '../../../types';
import { SwarmActivityGraph } from './SwarmActivityGraph';
import { buildSwarmGraphData } from './swarmBoardHelpers';
import { SwarmPackTerritoryMap } from './SwarmPackTerritoryMap';

const baseSwarm: SwarmState = {
  swarmId: 'swarm-territory-1',
  title: 'Pack Territory Test',
  coordinatorModel: 'claude-opus-4-6',
  channels: [{ name: 'main' }, { name: 'api' }],
  members: [
    {
      name: 'tracker',
      role: 'Explore repo layout',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      state: 'working',
      currentActivity: 'Mapping module boundaries',
      channels: ['main'],
    },
    {
      name: 'hunter',
      role: 'Implement parser',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      state: 'waiting',
      channels: ['main', 'api'],
    },
    {
      name: 'sentinel',
      role: 'Review diffs',
      provider: 'codex',
      model: 'gpt-5.3-codex',
      state: 'killed',
      channels: ['main'],
    },
  ],
  posts: [
    {
      seq: 1,
      author: 'coordinator',
      channel: 'main',
      text: '@tracker Map the API routes',
      mentions: ['tracker'],
      createdAtUnixMs: 1_700_000_000_000,
    },
    {
      seq: 2,
      author: 'tracker',
      channel: 'api',
      text: '@hunter Found routes, can you implement the parser?',
      mentions: ['hunter'],
      createdAtUnixMs: 1_700_000_005_000,
    },
    {
      seq: 3,
      author: 'hunter',
      channel: 'api',
      text: '[done] Parser implemented and verified',
      mentions: [],
      createdAtUnixMs: 1_700_000_010_000,
    },
  ],
};

describe('SwarmPackTerritoryMap', () => {
  it('defaults to Open clearing mode without duplicate title bar and switches cleanly to Hex mode', () => {
    render(<SwarmPackTerritoryMap swarmState={baseSwarm} />);

    const map = screen.getByTestId('swarm-territory-map');
    expect(map).toHaveAttribute('data-territory-mode', 'open');
    expect(screen.getByTestId('swarm-territory-mode-open')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('swarm-territory-mode-hex')).toHaveAttribute('aria-pressed', 'false');

    // No duplicate swarm title bar inside territory map
    expect(map.textContent).not.toContain('Pack Territory Test');

    const svg = screen.getByTestId('swarm-territory-svg');
    expect(svg.querySelectorAll('.swarm-clearing').length).toBeGreaterThanOrEqual(3);
    expect(svg.querySelectorAll('.swarm-hex')).toHaveLength(0);

    // Center-to-center clearing distance is spacious (>= 210px)
    const coordCircle = screen.getByTestId('swarm-territory-cell-__coordinator__').querySelector('circle');
    const workingCircle = screen.getByTestId('swarm-territory-cell-_working').querySelector('circle');
    expect(coordCircle).not.toBeNull();
    expect(workingCircle).not.toBeNull();
    const dist = Math.hypot(
      Number(workingCircle!.getAttribute('cx')) - Number(coordCircle!.getAttribute('cx')),
      Number(workingCircle!.getAttribute('cy')) - Number(coordCircle!.getAttribute('cy')),
    );
    expect(dist).toBeGreaterThanOrEqual(210);

    // Switch to Hex mode
    fireEvent.click(screen.getByTestId('swarm-territory-mode-hex'));
    expect(map).toHaveAttribute('data-territory-mode', 'hex');
    expect(screen.getByTestId('swarm-territory-mode-hex')).toHaveAttribute('aria-pressed', 'true');
    expect(svg.querySelectorAll('.swarm-hex').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId('swarm-territory-legend')).toBeInTheDocument();
  });

  it('renders frameless floating PackPoseFigure for working AND waiting members, and drops to avatar at tiny zoom', () => {
    const waitingSwarm: SwarmState = {
      ...baseSwarm,
      posts: [
        {
          seq: 1,
          author: 'coordinator',
          channel: 'main',
          text: '@tracker Map routes',
          mentions: ['tracker'],
          createdAtUnixMs: 1_700_000_000_000,
        },
        {
          seq: 2,
          author: 'hunter',
          channel: 'main',
          text: '@coordinator could you confirm target schema?',
          mentions: ['coordinator'],
          createdAtUnixMs: 1_700_000_005_000,
        },
      ],
    };

    render(<SwarmPackTerritoryMap swarmState={waitingSwarm} />);

    const coordToken = screen.getByTestId('swarm-territory-member-coordinator');
    const trackerToken = screen.getByTestId('swarm-territory-member-tracker');
    const hunterToken = screen.getByTestId('swarm-territory-member-hunter');

    for (const token of [coordToken, trackerToken, hunterToken]) {
      const figure = token.querySelector('[data-testid="pack-pose-figure"]');
      expect(figure).not.toBeNull();
      expect(figure).toHaveAttribute('data-pack-variant', 'floating');
    }

    // Zoom down below 0.65 -> tiny LOD swaps to compact PackCharacterAvatar
    const zoomOutBtn = screen.getByRole('button', { name: 'Zoom out' });
    fireEvent.click(zoomOutBtn);
    fireEvent.click(zoomOutBtn);
    fireEvent.click(zoomOutBtn);
    expect(screen.getByTestId('swarm-territory-zoom')).toHaveTextContent('55%');
    expect(trackerToken.querySelector('[data-testid="pack-character-avatar"]')).not.toBeNull();
    expect(trackerToken.querySelector('[data-testid="pack-pose-figure"]')).toBeNull();
  });

  it('renders thread-grouped cells from viewJson.threads, opens/dismisses detail card, and inspects workers', () => {
    const threadedSwarm: SwarmState = {
      ...baseSwarm,
      viewJson: {
        version: 1,
        workstreams: [
          { id: 'ws-explore', title: 'Discovery', owners: ['tracker'], state: 'active' },
          { id: 'ws-code', title: 'Core Parser', owners: ['hunter'], state: 'done' },
        ],
        threads: [
          { id: 'th-1', title: 'Exploration', goal: 'Map architecture', workstreams: ['ws-explore'] },
          { id: 'th-2', title: 'Build', goal: 'Ship parser', workstreams: ['ws-code'] },
        ],
      },
    };

    const onInspectWorker = vi.fn();
    render(<SwarmPackTerritoryMap swarmState={threadedSwarm} onInspectWorker={onInspectWorker} />);

    const exploreCell = screen.getByTestId('swarm-territory-cell-th-1');
    expect(exploreCell).toBeInTheDocument();
    expect(screen.getByTestId('swarm-territory-cell-th-2')).toBeInTheDocument();

    fireEvent.click(exploreCell);
    const detail = screen.getByTestId('swarm-territory-detail-card');
    expect(detail).toHaveTextContent('Exploration');
    expect(detail).toHaveTextContent('Map architecture');
    expect(detail).toHaveTextContent('@tracker');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('swarm-territory-detail-card')).toBeNull();

    // Clicking a member token directly invokes onInspectWorker
    fireEvent.click(screen.getByTestId('swarm-territory-member-hunter'));
    expect(onInspectWorker).toHaveBeenCalledWith(expect.objectContaining({ name: 'hunter' }));
  });

  it('supports zoom/pan controls and replaySeq filtering across timeline steps', () => {
    const { rerender } = render(<SwarmPackTerritoryMap swarmState={baseSwarm} replaySeq={1} />);

    // At seq=1 only coordinator and @tracker are born; @hunter is unborn
    expect(screen.getByTestId('swarm-territory-member-tracker')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-territory-member-hunter')).toBeNull();

    rerender(<SwarmPackTerritoryMap swarmState={baseSwarm} replaySeq={3} />);
    expect(screen.getByTestId('swarm-territory-member-hunter')).toBeInTheDocument();

    const zoomBox = screen.getByTestId('swarm-territory-zoom');
    expect(zoomBox).toHaveTextContent('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(zoomBox).toHaveTextContent('115%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(zoomBox).toHaveTextContent('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fit territory map' }));
    expect(zoomBox).toHaveTextContent('100%');
  });

  it('renders calm 2-row replay bar defaulting to Pack territory without baton/trail clutter and switches to Mentions', () => {
    const graphData = buildSwarmGraphData(baseSwarm.posts, baseSwarm.members);
    const onInspectWorker = vi.fn();

    render(
      <SwarmActivityGraph
        members={baseSwarm.members}
        parentModelLabel="Opus 4.6"
        graphData={graphData}
        posts={baseSwarm.posts}
        swarmState={baseSwarm}
        onInspectWorker={onInspectWorker}
      />,
    );

    // Calm 2-row player summary + Pack | Mentions switch defaulting to Pack (territory)
    expect(screen.getByTestId('swarm-graph-summary')).toHaveTextContent('3 posts · 10s');
    expect(screen.getByTestId('swarm-graph-view-territory')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-jump-start')).toBeInTheDocument();

    // Bulky Active Pack Baton & Handoff Trail removed from Territory mode
    expect(screen.queryByTestId('swarm-graph-baton-pose')).toBeNull();
    expect(screen.queryByText(/Active Pack Baton/i)).toBeNull();
    expect(screen.queryByText(/Handoff Trail/i)).toBeNull();
    expect(screen.queryByTestId('swarm-topology-svg')).toBeNull();

    // Switch to Mentions view
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
    const topologySvg = screen.getByTestId('swarm-topology-svg');
    expect(topologySvg).toBeInTheDocument();
    expect(topologySvg.querySelectorAll('image').length).toBeGreaterThanOrEqual(4);

    // Slim 1-line floating speaker footer in Mentions mode
    const speakerFooter = screen.getByTestId('swarm-graph-baton-pose');
    expect(speakerFooter).toBeInTheDocument();
    expect(speakerFooter.querySelector('[data-testid="pack-pose-figure"]')).toHaveAttribute('data-pack-variant', 'floating');
    expect(screen.queryByText(/Active Pack Baton/i)).toBeNull();
    expect(screen.queryByText(/Handoff Trail/i)).toBeNull();
    expect(screen.getByTestId('swarm-graph-expand-all')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-export-gif')).toBeInTheDocument();

    // Switch back to Pack territory
    fireEvent.click(screen.getByTestId('swarm-graph-view-territory'));
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-topology-svg')).toBeNull();
  });
});
