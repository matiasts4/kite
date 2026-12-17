import { describe, expect, it } from 'vitest';
import type { OddSpecItemDto } from '../../../lib/ipc/oddTracker';
import type { GitTimelineSnapshotDto } from '../../../lib/ipc/workspaceMods';
import type { ModAgentItem, ModGitSlice, ModThreadItem } from '../../../lib/mods/modTypes';
import {
  buildArchitectureBlueprint,
  buildPlanDag,
  formatScopedNodeEditPrompt,
  parseMermaidArchitecture,
} from './planBlueprintGraph';

const sampleGitSlice: ModGitSlice = {
  workspaceId: 'ws-kite',
  workspaceName: 'kite',
  branch: 'feat/plan-blueprint',
  ahead: 2,
  behind: 0,
  changedCount: 3,
  modifiedFiles: [
    { path: 'src/components/mods/widgets/PlanBlueprintMapMod.tsx', status: 'M', insertions: 120, deletions: 4 },
    { path: 'src/components/mods/widgets/planBlueprintGraph.ts', status: 'A', insertions: 310, deletions: 0 },
    { path: 'src-tauri/src/odd_tracker.rs', status: 'M', insertions: 14, deletions: 2 },
  ],
  worktrees: [
    { path: 'C:/repo/kite', branch: 'feat/plan-blueprint', isMain: true, dirtyCount: 3 },
  ],
};

const sampleThreads: ModThreadItem[] = [
  {
    id: 'thread-plan',
    title: 'Implement flagship-mods-dev-instruments plan blueprint',
    status: 'running',
    isActive: true,
    updatedAtMs: 1700000000000,
  },
];

const sampleAgents: ModAgentItem[] = [
  {
    id: 'agent-fe',
    name: 'Frontend Builder',
    status: 'running',
    tool: 'edit_file',
    threadId: 'thread-plan',
    elapsedMs: 12_400,
  },
  {
    id: 'agent-qa',
    name: 'Spec Verifier',
    status: 'completed',
    tool: 'vitest',
    elapsedMs: 68_000,
  },
];

describe('planBlueprintGraph', () => {
  it('builds a layered ODD plan DAG with phases, completion percentage, live agent editing arcs, and dashed trails', () => {
    const specs: OddSpecItemDto[] = [
      {
        slug: 'phase-1-platform',
        title: 'Phase 1 Platform Foundation',
        objective: 'Core v3 mod runtime',
        tier: 'public',
        relativePath: 'odd/tasks/phase-1-platform.md',
        status: 'completed',
        module: 'platform',
        specsCount: 2,
        totalTasks: 4,
        completedTasks: 4,
        pendingTasks: 0,
        progressPct: 100,
        modifiedAtUnixMs: 1700000000000,
        tasks: [],
      },
      {
        slug: 'flagship-mods-dev-instruments',
        title: 'Flagship Dev Instruments',
        objective: 'Live Plan & Blueprint Map',
        tier: 'public',
        relativePath: 'odd/tasks/flagship-mods-dev-instruments.md',
        status: 'in-progress',
        module: 'mods',
        supersedes: ['phase-1-platform'],
        specsCount: 4,
        totalTasks: 5,
        completedTasks: 2,
        pendingTasks: 3,
        progressPct: 40,
        modifiedAtUnixMs: 1700000005000,
        tasks: [],
      },
    ];

    const graph = buildPlanDag({
      specs,
      gitSlice: sampleGitSlice,
      agents: sampleAgents,
      threads: sampleThreads,
    });

    expect(graph.source).toBe('odd');
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes.every((n) => !n.inferred)).toBe(true);
    expect(graph.phases).toHaveLength(2);
    expect(graph.completionPct).toBe(67); // 6 / 9
    expect(graph.edges.some((e) => e.kind === 'supersedes')).toBe(true);

    expect(graph.agentArcs).toHaveLength(1);
    expect(graph.agentArcs[0].targetNodeId).toBe('spec:flagship-mods-dev-instruments');
    expect(graph.agentArcs[0].badgeText).toMatch(/^Editing · .+ ×\d+ · 12s$/);

    expect(graph.agentTrails.length).toBeGreaterThanOrEqual(1);
  });

  it('automatically builds an INFERRED DAG fallback from GitTimelineSnapshotDto when zero ODD specs exist', () => {
    const gitSnapshot: GitTimelineSnapshotDto = {
      workspacePath: 'C:/repo/demo',
      isGitRepo: true,
      branch: 'feat/blueprint-canvas',
      ahead: 1,
      behind: 0,
      dirtyCount: 2,
      branches: [
        { name: 'feat/blueprint-canvas', isCurrent: true, commitShortHash: 'a1b2c3d' },
        { name: 'main', isCurrent: false, commitShortHash: '9988776' },
      ],
      worktrees: [
        { path: 'C:/repo/demo', branch: 'feat/blueprint-canvas', headShortHash: 'a1b2c3d', isBare: false, isDetached: false },
      ],
      commits: [
        {
          hash: 'a1b2c3d4e5f6',
          shortHash: 'a1b2c3d',
          subject: 'feat(mods): wire interactive canvas',
          author: 'Dev',
          relativeTime: '5m ago',
          refs: ['HEAD -> feat/blueprint-canvas'],
          parents: ['9988776'],
        },
      ],
    };

    const graph = buildPlanDag({
      specs: [],
      gitSnapshot,
      gitSlice: sampleGitSlice,
      agents: sampleAgents,
      threads: sampleThreads,
    });

    expect(graph.source).toBe('inferred');
    expect(graph.nodes.length).toBeGreaterThanOrEqual(4);
    expect(graph.nodes.every((n) => n.inferred)).toBe(true);
    expect(graph.phases.map((p) => p.label)).toEqual(['Branches', 'Worktrees', 'Recent Commits']);
    expect(graph.edges.length).toBeGreaterThanOrEqual(2);
    expect(graph.agentArcs).toHaveLength(1);
  });

  it('parses Mermaid architecture blocks with subgraphs, labeled edges, and dashed links', () => {
    const mermaid = `
      flowchart LR
        subgraph Frontend
          ui[Plan Canvas]
          bus(Shared Bus)
        end
        subgraph Backend
          ipc[(Tauri IPC)]
        end
        ui -->|select node| bus
        bus -.->|invoke| ipc
    `;

    const bp = parseMermaidArchitecture(mermaid, sampleAgents);
    expect(bp.source).toBe('mermaid');
    expect(bp.direction).toBe('LR');
    expect(bp.nodes.map((n) => n.id)).toEqual(['ui', 'bus', 'ipc']);
    expect(bp.nodes[0].label).toBe('Plan Canvas');
    expect(bp.groups.map((g) => g.label)).toEqual(['Frontend', 'Backend']);
    expect(bp.edges).toHaveLength(2);
    expect(bp.edges[0].label).toBe('select node');
    expect(bp.edges[1].dashed).toBe(true);
  });

  it('synthesizes a workspace module blueprint when no Mermaid text is provided and formats scoped edit prompts', () => {
    const bp = buildArchitectureBlueprint({
      gitSlice: sampleGitSlice,
      agents: sampleAgents,
    });
    expect(bp.source).toBe('synthesized');
    expect(bp.nodes.length).toBeGreaterThanOrEqual(3);
    expect(bp.edges.length).toBeGreaterThanOrEqual(2);

    const prompt = formatScopedNodeEditPrompt(
      { id: 'plan_canvas', label: 'Plan DAG Canvas' },
      'add keyboard shortcuts for zoom'
    );
    expect(prompt).toBe(
      'Scoped architecture change on node Plan DAG Canvas (plan_canvas): add keyboard shortcuts for zoom'
    );
  });
});
