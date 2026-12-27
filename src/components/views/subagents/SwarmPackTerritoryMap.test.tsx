import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  PACK_PIXEL_PRESET_STORAGE_KEY,
  writeStoredPackPixelPreset,
} from '../../../lib/pack/packPixelPack';
import {
  clearInstalledStudio3DPacksForTests,
  installStudio3DPack,
} from '../../../lib/pack/studio3dCharacterPacks';
import { OPEN_MARKETPLACE_EVENT } from '../../../lib/marketplaceNav';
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
  beforeEach(() => {
    window.localStorage.removeItem(PACK_PIXEL_PRESET_STORAGE_KEY);
    clearInstalledStudio3DPacksForTests();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    window.localStorage.removeItem(PACK_PIXEL_PRESET_STORAGE_KEY);
    clearInstalledStudio3DPacksForTests();
    resetAppLocaleForTests();
  });

  it('defaults to Concept 2 spatial stage in Open mode without duplicate title bar and switches cleanly to Hex mode', () => {
    render(<SwarmPackTerritoryMap swarmState={baseSwarm} />);

    const map = screen.getByTestId('swarm-territory-map');
    expect(map).toHaveAttribute('data-territory-mode', 'open');
    expect(map).toHaveAttribute('data-orientation', 'vertical');
    expect(screen.getByTestId('swarm-territory-mode-open')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('swarm-territory-mode-hex')).toHaveAttribute('aria-pressed', 'false');

    // No duplicate swarm title bar inside territory map
    expect(map.textContent).not.toContain('Pack Territory Test');

    // Solid illuminated Concept 2 stage — no random background wavy contour ridges in Open mode
    const svg = screen.getByTestId('swarm-territory-svg');
    expect(svg.querySelectorAll('.swarm-territory__ridge')).toHaveLength(0);
    expect(svg.querySelectorAll('.swarm-hex')).toHaveLength(0);
    expect(svg.querySelectorAll('animateMotion')).toHaveLength(0);

    // Three.js Studio3DPedestal for Alpha flagship dais + tapered luminous filaments + 3D subagent coasters
    const alphaDais = screen.getByTestId('swarm-alpha-dais');
    expect(alphaDais).toBeInTheDocument();
    expect(alphaDais.querySelector('[data-pedestal-kind="alpha"]')).not.toBeNull();
    const trackerPedestal = screen.getByTestId('swarm-pedestal-tracker');
    expect(trackerPedestal).toBeInTheDocument();
    expect(trackerPedestal.querySelector('[data-pedestal-kind="primary"]')).not.toBeNull();
    expect(screen.getByTestId('swarm-pedestal-hunter')).toBeInTheDocument();
    const trackerFilament = screen.getByTestId('swarm-filament-tracker');
    const ribbonPath = trackerFilament.querySelector('path.swarm-spatial__filament-ribbon');
    expect(ribbonPath).not.toBeNull();
    expect(ribbonPath!.getAttribute('d')?.endsWith(' Z')).toBe(true);

    // Enlarged stage-tier Pack figures for Alpha and workers
    expect(
      screen.getByTestId('swarm-territory-member-coordinator').querySelector('.pack-pose-stage--stage'),
    ).not.toBeNull();
    expect(
      screen.getByTestId('swarm-territory-member-tracker').querySelector('.pack-pose-stage--stage'),
    ).not.toBeNull();

    // Switch to Hex mode
    fireEvent.click(screen.getByTestId('swarm-territory-mode-hex'));
    expect(map).toHaveAttribute('data-territory-mode', 'hex');
    expect(screen.getByTestId('swarm-territory-mode-hex')).toHaveAttribute('aria-pressed', 'true');
    const hexSvg = screen.getByTestId('swarm-territory-svg');
    expect(hexSvg.querySelectorAll('.swarm-hex').length).toBeGreaterThanOrEqual(3);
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

  it('renders thread-grouped cells in Hex mode, opens/dismisses detail card, and inspects workers', () => {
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

    // Clicking a pedestal directly in Open mode invokes onInspectWorker
    fireEvent.click(screen.getByTestId('swarm-territory-member-hunter'));
    expect(onInspectWorker).toHaveBeenCalledWith(expect.objectContaining({ name: 'hunter' }));

    // Thread-grouped hex cells render in Hex mode
    fireEvent.click(screen.getByTestId('swarm-territory-mode-hex'));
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

    // Back to Pack territory
    fireEvent.click(screen.getByTestId('swarm-graph-view-territory'));
    expect(screen.getByTestId('swarm-territory-map')).toBeInTheDocument();
    expect(screen.queryByTestId('swarm-topology-svg')).toBeNull();
  });

  it('renders Tactical Pack Field terrain, Alpha sonar, live activity micro-bubble, and Orbital Constellation hover-focus dimming (S15)', () => {
    const activeSwarm: SwarmState = {
      ...baseSwarm,
      members: [
        {
          name: 'tracker',
          role: 'Explore repo layout',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          state: 'working',
          currentActivity: 'Reading C:/Users/PC/Desktop/Proyectos/kite/src/components/RightDock.tsx',
          channels: ['main'],
        },
        {
          name: 'hunter',
          role: 'Implement parser',
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          state: 'waiting',
          channels: ['main'],
        },
        {
          name: 'sentinel',
          role: 'Review diffs',
          provider: 'codex',
          model: 'gpt-5.3-codex',
          state: 'waiting',
          channels: ['main'],
        },
      ],
    };

    const graphData = buildSwarmGraphData(activeSwarm.posts, activeSwarm.members);
    render(
      <SwarmActivityGraph
        members={activeSwarm.members}
        parentModelLabel="Opus 4.6"
        graphData={graphData}
        posts={activeSwarm.posts}
        swarmState={activeSwarm}
      />,
    );

    // Concept 2 spatial stage: GPU-composited luminous pulse bead, pedestal halo, zero background ridges, and live micro-bubble
    const territorySvg = screen.getByTestId('swarm-territory-svg');
    expect(territorySvg.querySelectorAll('.swarm-territory__ridge')).toHaveLength(0);
    expect(territorySvg.querySelector('.swarm-spatial__filament-pulse-dot')).not.toBeNull();
    expect(territorySvg.querySelector('animateMotion')).toBeNull();
    const trackerBubble = screen.getByTestId('swarm-territory-bubble-tracker');
    expect(trackerBubble).toHaveTextContent('Reading …/components/RightDock.tsx');

    // Switch to Mentions -> circle-free unclipped enlarged sculpted busts with hover-focus dimming & compact HUD (S17)
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
    const constellationSvg = screen.getByTestId('swarm-topology-svg');
    expect(constellationSvg.querySelector('.swarm-constellation__guide-ring')).toBeNull();
    expect(constellationSvg.querySelector('.swarm-constellation__halo')).toBeNull();
    expect(constellationSvg.querySelectorAll('clipPath')).toHaveLength(0);
    expect(constellationSvg.querySelectorAll('circle')).toHaveLength(0);
    expect(constellationSvg.querySelectorAll('.swarm-constellation__ridge').length).toBeGreaterThanOrEqual(2);
    const coordImg = screen.getByTestId('swarm-topology-coordinator').querySelector('image');
    const trackerImg = screen.getByTestId('swarm-topology-node-tracker').querySelector('image');
    expect(Number(coordImg?.getAttribute('width'))).toBeGreaterThanOrEqual(96);
    expect(Number(trackerImg?.getAttribute('width'))).toBeGreaterThanOrEqual(78);
    expect(screen.getByTestId('swarm-graph-top-strip')).toBeInTheDocument();
    expect(screen.getByTestId('swarm-graph-controls')).toBeInTheDocument();

    const trackerNode = screen.getByTestId('swarm-topology-node-tracker');
    const sentinelNode = screen.getByTestId('swarm-topology-node-sentinel');
    fireEvent.mouseEnter(trackerNode);
    expect(constellationSvg).toHaveAttribute('data-focused-node', 'tracker');
    expect(sentinelNode.getAttribute('class')).toContain('swarm-constellation--dimmed');
    expect(trackerNode.getAttribute('class')).not.toContain('swarm-constellation--dimmed');

    fireEvent.mouseLeave(trackerNode);
    expect(constellationSvg).toHaveAttribute('data-focused-node', '');
    expect(sentinelNode.getAttribute('class')).not.toContain('swarm-constellation--dimmed');
  });

  it('switches territory map and replay HUD labels live between en and es', () => {
    const graphData = buildSwarmGraphData(baseSwarm.posts, baseSwarm.members);
    render(
      <SwarmActivityGraph
        members={baseSwarm.members}
        parentModelLabel="Opus 4.6"
        graphData={graphData}
        posts={baseSwarm.posts}
        swarmState={baseSwarm}
      />,
    );

    expect(screen.getByTestId('swarm-graph-view-territory')).toHaveTextContent('Pack');
    expect(screen.getByTestId('swarm-graph-view-mentions')).toHaveTextContent('Mentions');
    expect(screen.getByTestId('swarm-territory-mode-open')).toHaveTextContent('Open');
    expect(screen.getByTestId('swarm-territory-legend')).toHaveTextContent('Active');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('swarm-graph-view-territory')).toHaveTextContent('Manada');
    expect(screen.getByTestId('swarm-graph-view-mentions')).toHaveTextContent('Menciones');
    expect(screen.getByTestId('swarm-territory-mode-open')).toHaveTextContent('Abierto');
    expect(screen.getByTestId('swarm-territory-legend')).toHaveTextContent('Activos');
    expect(screen.getByTestId('swarm-graph-hide-inactive')).toHaveTextContent('Ocultar inactivos');

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByTestId('swarm-graph-hide-inactive')).toHaveTextContent('Hide inactive');
  });

  it('renders Studio 3D figures by default with a dedicated single-row non-overlapping toolbar, SelectMenu pack switcher, and Pixel pack fallback', async () => {
    const richSwarm: SwarmState = {
      ...baseSwarm,
      members: [
        { name: 'tracker', role: 'Explore', state: 'working', channels: ['main'] },
        { name: 'hunter', role: 'Code', state: 'waiting', channels: ['main'] },
        { name: 'sentinel', role: 'Review', state: 'waiting', failureKind: 'error', channels: ['main'] },
      ],
      posts: [
        {
          seq: 1,
          author: 'coordinator',
          channel: 'main',
          text: '@tracker map codebase, @hunter wait, @sentinel review',
          mentions: ['tracker', 'hunter', 'sentinel'],
          createdAtUnixMs: 1700000001000,
        },
        {
          seq: 2,
          author: 'hunter',
          channel: 'main',
          text: '[done] Implemented feature cleanly',
          mentions: ['coordinator'],
          createdAtUnixMs: 1700000002000,
        },
      ],
      viewJson: {
        attention: [
          {
            id: 'att-1',
            kind: 'decision',
            severity: 'high',
            title: 'Approve migration slice',
          },
        ],
      },
    };

    act(() => {
      installStudio3DPack('studio3d-plush');
    });

    const graphData = buildSwarmGraphData(richSwarm.posts, richSwarm.members);
    render(
      <SwarmActivityGraph
        members={richSwarm.members}
        parentModelLabel="Opus 4.6"
        graphData={graphData}
        posts={richSwarm.posts}
        swarmState={richSwarm}
      />,
    );

    const map = screen.getByTestId('swarm-territory-map');
    const toolbar = screen.getByTestId('swarm-territory-toolbar');
    const viewport = map.querySelector('.swarm-territory__viewport');
    expect(viewport).not.toBeNull();
    // Single-row toolbar sits cleanly OUTSIDE the viewport so it never overlaps/clips Alpha
    expect(viewport!.contains(toolbar)).toBe(false);
    expect(map.querySelector('.swarm-territory__floating-controls')).toBeNull();

    expect(map.querySelector('canvas')).toBeNull();
    expect(map.querySelector('.swarm-territory__wolf-wrap--flip-x')).toBeNull();
    expect(map).toHaveAttribute('data-pixel-preset', 'studio3d');

    const coordFig = screen
      .getByTestId('swarm-territory-member-coordinator')
      .querySelector('[data-testid="pack-pose-figure"]');
    const trackerFig = screen
      .getByTestId('swarm-territory-member-tracker')
      .querySelector('[data-testid="pack-pose-figure"]');
    const hunterFig = screen
      .getByTestId('swarm-territory-member-hunter')
      .querySelector('[data-testid="pack-pose-figure"]');
    const sentinelFig = screen
      .getByTestId('swarm-territory-member-sentinel')
      .querySelector('[data-testid="pack-pose-figure"]');

    expect(coordFig).toHaveAttribute('data-pack-render', 'studio3d');
    expect(coordFig).toHaveAttribute('data-pack-pixel-archetype', 'coordinator');
    expect(coordFig).toHaveAttribute('data-pack-pixel-state', 'needs_you');
    expect(trackerFig).toHaveAttribute('data-pack-render', 'studio3d');
    expect(trackerFig).toHaveAttribute('data-pack-pixel-state', 'working');
    expect(hunterFig).toHaveAttribute('data-pack-pixel-state', 'done');
    expect(sentinelFig).toHaveAttribute('data-pack-pixel-state', 'issue');

    // Compact SelectMenu switches cleanly to installed Studio 3D packs and opens Marketplace
    const presetPicker = screen.getByTestId('swarm-territory-preset-picker');
    const trigger = within(presetPicker).getByRole('combobox');
    expect(trigger).toHaveTextContent('Studio 3D');
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: /Plush Crew/i }));
    expect(map).toHaveAttribute('data-pixel-preset', 'studio3d-plush');

    const openMktSpy = vi.fn();
    window.addEventListener(OPEN_MARKETPLACE_EVENT, openMktSpy);
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('option', { name: /Browse Marketplace/i }));
    expect(openMktSpy).toHaveBeenCalledTimes(1);
    window.removeEventListener(OPEN_MARKETPLACE_EVENT, openMktSpy);

    // Mentions Constellation uses Studio 3D portraits by default
    fireEvent.click(screen.getByTestId('swarm-graph-view-mentions'));
    const topologySvg = screen.getByTestId('swarm-topology-svg');
    const studioImages = Array.from(topologySvg.querySelectorAll('image'));
    expect(studioImages.length).toBeGreaterThanOrEqual(4);
    for (const img of studioImages) {
      expect(img).toHaveAttribute('data-pack-render', 'studio3d');
      expect((img.getAttribute('href') ?? '').startsWith('data:image/')).toBe(true);
    }

    // Switching back to Pixel pack ('pack') preserves cached SVG Pixel Pack sprites cleanly
    act(() => {
      writeStoredPackPixelPreset('pack');
    });
    const pixelImages = Array.from(topologySvg.querySelectorAll('image'));
    for (const img of pixelImages) {
      expect(img).toHaveAttribute('data-pack-render', 'pixel');
      const href = img.getAttribute('href') ?? '';
      expect(href.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
      expect(href).not.toContain('/assets/pack/');
    }
  });

  it('groups 21 workers into 4 primary + 3 secondary 3D pedestals + expandable glass Archive Capsule in sidebar portrait mode', () => {
    const bigMembers = Array.from({ length: 21 }, (_, idx) => ({
      name: `w-${idx + 1}`,
      role: `Task slice ${idx + 1}`,
      provider: idx % 2 === 0 ? 'claude' : 'gemini',
      model: 'test-model',
      state: idx < 2 ? 'working' : 'waiting',
      channels: ['main'],
    }));
    const bigPosts = bigMembers.map((m, idx) => ({
      seq: idx + 1,
      author: m.name,
      channel: 'main',
      text: idx < 2 ? `Working ${m.name}` : `[done] Completed ${m.name}`,
      mentions: [],
      createdAtUnixMs: 1_700_000_000_000 + idx * 1000,
    }));
    const bigSwarm: SwarmState = {
      swarmId: 'swarm-21',
      title: 'Big Pack',
      channels: [{ name: 'main' }],
      members: bigMembers,
      posts: bigPosts,
    };

    const onInspectWorker = vi.fn();
    render(
      <SwarmPackTerritoryMap
        swarmState={bigSwarm}
        onInspectWorker={onInspectWorker}
      />,
    );

    const map = screen.getByTestId('swarm-territory-map');
    expect(map).toHaveAttribute('data-orientation', 'vertical');

    // 4 primary + 3 secondary 3D pedestals rendered cleanly on stage
    expect(map.querySelectorAll('.swarm-pedestal--primary')).toHaveLength(4);
    expect(map.querySelectorAll('.swarm-pedestal--secondary')).toHaveLength(3);
    expect(map.querySelectorAll('[data-pedestal-kind="alpha"]')).toHaveLength(1);
    expect(map.querySelectorAll('[data-pedestal-kind="primary"]')).toHaveLength(4);
    expect(map.querySelectorAll('[data-pedestal-kind="secondary"]')).toHaveLength(3);

    // Remaining 14 workers grouped cleanly inside the glass Archive Capsule
    const capsule = screen.getByTestId('swarm-archive-capsule');
    expect(capsule).toBeInTheDocument();
    expect(capsule).toHaveAttribute('aria-expanded', 'false');
    expect(capsule).toHaveTextContent('Waves · 14 done');

    // Open archive drawer, verify all 14 rows, inspect one, and close via Escape
    fireEvent.click(capsule);
    expect(capsule).toHaveAttribute('aria-expanded', 'true');
    const drawer = screen.getByTestId('swarm-archive-drawer');
    expect(drawer).toBeInTheDocument();
    expect(drawer.querySelectorAll('.swarm-archive-drawer__row')).toHaveLength(14);

    const firstArchivedBtn = drawer.querySelector('.swarm-archive-drawer__row') as HTMLButtonElement;
    fireEvent.click(firstArchivedBtn);
    expect(onInspectWorker).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('swarm-archive-drawer')).toBeNull();
  });
});
