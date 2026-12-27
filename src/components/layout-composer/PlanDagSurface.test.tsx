import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { OddSpecItemDto, OddSpecsSnapshotDto } from '../../lib/ipc/oddTracker';
import type { Workspace } from '../../types';
import { validateSurfaceTree } from '../../lib/templates/surfaceTreeTypes';
import { buildPlanDagLayout, PlanDagSurface } from './PlanDagSurface';

const mockScanOddSpecs = vi.fn<() => Promise<OddSpecsSnapshotDto>>();
const mockEnsureFilesResource = vi.fn();
const mockListFilesDirectory = vi.fn();
const mockReadFilesText = vi.fn();
const mockSaveFilesText = vi.fn();
const mockIsTauriEnvironment = vi.fn(() => true);

vi.mock('../../lib/ipc/oddTracker', () => ({
  scanOddSpecs: (...args: unknown[]) => mockScanOddSpecs(...(args as [])),
}));

vi.mock('../../lib/ipc/files', () => ({
  ensureFilesResource: (...args: unknown[]) => mockEnsureFilesResource(...args),
  listFilesDirectory: (...args: unknown[]) => mockListFilesDirectory(...args),
  readFilesText: (...args: unknown[]) => mockReadFilesText(...args),
  saveFilesText: (...args: unknown[]) => mockSaveFilesText(...args),
}));

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: () => mockIsTauriEnvironment(),
}));

vi.mock('../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: () => [],
}));

const WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'kite',
    createdAtUnixMs: 1000,
    lastOpenedAtUnixMs: 2000,
    pinned: false,
    available: true,
  },
];

const SAMPLE_SPECS: OddSpecItemDto[] = [
  {
    slug: 'phase-1-core',
    title: 'Phase 1 Core Platform',
    objective: 'Establish composable surface tree engine.',
    tier: 'public',
    relativePath: 'odd/tasks/phase-1-core.md',
    status: 'completed',
    module: 'platform',
    specsCount: 2,
    totalTasks: 3,
    completedTasks: 3,
    pendingTasks: 0,
    progressPct: 100,
    modifiedAtUnixMs: 1000,
    tasks: [
      { id: 'T1', completed: true, specs: ['S1'], risk: null, highRisk: false, description: 'Schema v3' },
    ],
  },
  {
    slug: 'phase-2-layouts',
    title: 'Phase 2 Flagship Layouts',
    objective: 'Rebuild layouts into v3 topologies.',
    tier: 'public',
    relativePath: 'odd/tasks/phase-2-layouts.md',
    status: 'in-progress',
    module: 'layouts',
    supersedes: ['phase-1-core'],
    specsCount: 5,
    totalTasks: 5,
    completedTasks: 2,
    pendingTasks: 3,
    progressPct: 40,
    modifiedAtUnixMs: 2000,
    tasks: [
      { id: 'T4', completed: false, specs: ['S4'], risk: 'item 3', highRisk: true, description: 'Plan DAG surface' },
    ],
  },
  {
    slug: 'phase-3-polish',
    title: 'Phase 3 Studio Polish',
    objective: 'Final performance and motion sweep.',
    tier: 'public',
    relativePath: 'odd/tasks/phase-3-polish.md',
    status: 'pending',
    module: 'studio',
    supersedes: ['phase-2-layouts'],
    specsCount: 2,
    totalTasks: 4,
    completedTasks: 0,
    pendingTasks: 4,
    progressPct: 0,
    modifiedAtUnixMs: 3000,
    tasks: [],
  },
];

const SAMPLE_MD = [
  '# Phase 2 Flagship Layouts',
  '',
  '## Specs',
  '',
  '- **S4** — Interactive `PlanDagSurface` with *formatted* markdown.',
  '- [x] **T1** Completed calm inbox',
  '- [ ] **T4** Wire Architecture & Plans',
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Core] --> B[Layouts] --> C[Polish]',
  '```',
].join('\n');

describe('PlanDagSurface (S4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsTauriEnvironment.mockReturnValue(true);
    mockScanOddSpecs.mockResolvedValue({
      workspacePath: 'ws-kite',
      scannedAtMs: 1234,
      totalOddCount: SAMPLE_SPECS.length,
      openCount: 1,
      inProgressCount: 1,
      completedCount: 1,
      totalTasks: 12,
      totalCompletedTasks: 5,
      totalPendingTasks: 7,
      specs: SAMPLE_SPECS,
    });
    mockEnsureFilesResource.mockResolvedValue({
      resourceId: 'res-1',
      root: { entryId: 'root-id' },
    });
    mockListFilesDirectory.mockImplementation(
      async (_wsId: string, _resId: string, parentId: string) => {
        if (parentId === 'root-id') {
          return { entries: [{ entryId: 'odd-dir', displayName: 'odd', kind: 'directory' }] };
        }
        if (parentId === 'odd-dir') {
          return { entries: [{ entryId: 'tasks-dir', displayName: 'tasks', kind: 'directory' }] };
        }
        return {
          entries: [
            { entryId: 'file-p1', displayName: 'phase-1-core.md', kind: 'file' },
            { entryId: 'file-p2', displayName: 'phase-2-layouts.md', kind: 'file' },
            { entryId: 'file-p3', displayName: 'phase-3-polish.md', kind: 'file' },
          ],
        };
      }
    );
    mockReadFilesText.mockResolvedValue({
      text: SAMPLE_MD,
      revision: 'rev-1',
    });
    mockSaveFilesText.mockResolvedValue({
      text: '# Updated Spec',
      revision: 'rev-2',
    });
  });

  it('builds horizontal (top) and vertical rail (side) DAG layouts with dependency edges and tones', () => {
    const graph = buildPlanDagLayout(SAMPLE_SPECS);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(2);

    const bySlug = new Map(graph.nodes.map((n) => [n.slug, n]));
    expect(bySlug.get('phase-1-core')?.tone).toBe('completed');
    expect(bySlug.get('phase-2-layouts')?.tone).toBe('in_progress');
    expect(bySlug.get('phase-3-polish')?.tone).toBe('planned');
    expect(bySlug.get('phase-1-core')!.x).toBeLessThan(bySlug.get('phase-2-layouts')!.x);
    expect(bySlug.get('phase-2-layouts')!.x).toBeLessThan(bySlug.get('phase-3-polish')!.x);

    const sideGraph = buildPlanDagLayout(SAMPLE_SPECS, 'side');
    const sideBySlug = new Map(sideGraph.nodes.map((n) => [n.slug, n]));
    expect(sideBySlug.get('phase-1-core')!.x).toBe(sideBySlug.get('phase-2-layouts')!.x);
    expect(sideBySlug.get('phase-1-core')!.y).toBeLessThan(sideBySlug.get('phase-2-layouts')!.y);
    expect(sideBySlug.get('phase-2-layouts')!.y).toBeLessThan(sideBySlug.get('phase-3-polish')!.y);
  });

  it('renders SVG DAG nodes, supports zoom controls, and renders formatted Markdown + Mermaid', async () => {
    render(
      <PlanDagSurface
        agents={[]}
        onSelectThread={vi.fn()}
        selectedThreadId={null}
        selectedWorkspaceId="ws-kite"
        threads={[]}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );

    const activeNode = await screen.findByTestId('plan-dag-node-phase-2-layouts');
    expect(activeNode).toHaveAttribute('data-node-tone', 'in_progress');
    expect(screen.getByTestId('plan-dag-node-phase-1-core')).toHaveAttribute(
      'data-node-tone',
      'completed'
    );
    expect(screen.getByTestId('plan-dag-node-phase-3-polish')).toHaveAttribute(
      'data-node-tone',
      'planned'
    );

    // Zoom controls update zoom percentage and viewport transform
    expect(screen.getByTestId('plan-dag-zoom-level')).toHaveTextContent('100%');
    fireEvent.click(screen.getByTestId('plan-dag-zoom-in'));
    expect(screen.getByTestId('plan-dag-zoom-level')).toHaveTextContent('120%');
    fireEvent.click(screen.getByTestId('plan-dag-zoom-reset'));
    expect(screen.getByTestId('plan-dag-zoom-level')).toHaveTextContent('100%');

    // Markdown renders formatted bold/code/mermaid and pass/next status tags
    const mdPane = await screen.findByTestId('plan-dag-markdown');
    expect(mdPane.textContent).not.toContain('**S4**');
    expect(mdPane.querySelector('strong')?.textContent).toBe('S4');
    expect(mdPane.querySelector('code')?.textContent).toBe('PlanDagSurface');
    expect(screen.getByTestId('plan-dag-mermaid')).toBeInTheDocument();
    expect(mdPane.querySelectorAll('.pds-status-tag--pass')).toHaveLength(1);
    expect(mdPane.querySelectorAll('.pds-status-tag')).toHaveLength(2);
    expect(screen.getByTestId('plan-dag-canvas').querySelectorAll('[data-edge-style="dashed"]').length).toBeGreaterThanOrEqual(1);
  });

  it('supports inline Edit + Save and dispatches kite:insert-prompt for the selected plan', async () => {
    const dispatched: Array<{ text?: string; source?: string }> = [];
    const listener = (ev: Event) => {
      dispatched.push((ev as CustomEvent<{ text?: string; source?: string }>).detail ?? {});
    };
    window.addEventListener('kite:insert-prompt', listener);

    try {
      render(
        <PlanDagSurface
          agents={[]}
          onSelectThread={vi.fn()}
          selectedThreadId={null}
          selectedWorkspaceId="ws-kite"
          threads={[]}
          workMode="code"
          workspaces={WORKSPACES}
        />
      );

      await screen.findByTestId('plan-dag-markdown');

      // Inline edit and save
      fireEvent.click(screen.getByTestId('plan-dag-edit-btn'));
      const editor = screen.getByTestId('plan-dag-editor') as HTMLTextAreaElement;
      fireEvent.change(editor, { target: { value: '# Updated Spec\n\n- **S4** Revised' } });
      fireEvent.click(screen.getByTestId('plan-dag-save-btn'));

      await waitFor(() => {
        expect(mockSaveFilesText).toHaveBeenCalledWith(
          'ws-kite',
          'res-1',
          'file-p2',
          'rev-1',
          '# Updated Spec\n\n- **S4** Revised'
        );
      });
      expect(await screen.findByText('Updated Spec')).toBeInTheDocument();

      // Dispatch next task to active thread
      fireEvent.click(screen.getByTestId('plan-dag-dispatch-btn'));
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.text).toBe('Implement next task from phase-2-layouts');
    } finally {
      window.removeEventListener('kite:insert-prompt', listener);
    }
  });

  it('shows a graceful empty state when workspace has no ODD plans', async () => {
    mockScanOddSpecs.mockResolvedValueOnce({
      workspacePath: 'ws-kite',
      scannedAtMs: 0,
      totalOddCount: 0,
      openCount: 0,
      inProgressCount: 0,
      completedCount: 0,
      totalTasks: 0,
      totalCompletedTasks: 0,
      totalPendingTasks: 0,
      specs: [],
    });

    render(
      <PlanDagSurface
        agents={[]}
        onSelectThread={vi.fn()}
        selectedThreadId={null}
        selectedWorkspaceId="ws-kite"
        threads={[]}
        workMode="code"
        workspaces={WORKSPACES}
      />
    );

    expect(await screen.findByTestId('plan-dag-empty')).toBeInTheDocument();
  });

  it('plans/template.json v3 surfaceTree and option patches pass validateSurfaceTree', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (p: string, enc: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };

    const raw = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'packs', 'plans', 'template.json'), 'utf8')
    ) as {
      schemaVersion: number;
      version: string;
      name: string;
      themeDefaults: { darkThemeId: string };
      layout: { surfaceTree: unknown };
      options: Array<{ choices?: Array<{ patch?: { surfaceTree?: unknown } }> }>;
    };

    expect(raw.schemaVersion).toBe(3);
    expect(raw.version).toBe('3.3.0');
    expect(raw.themeDefaults.darkThemeId).toBe('kite-dark');
    expect(raw.name).toBe('Architecture & Plans');
    expect(validateSurfaceTree(raw.layout.surfaceTree).ok).toBe(true);
    for (const opt of raw.options) {
      for (const choice of opt.choices ?? []) {
        if (choice.patch?.surfaceTree) {
          expect(validateSurfaceTree(choice.patch.surfaceTree).ok).toBe(true);
        }
      }
    }
  });
});
