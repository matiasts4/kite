import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DefaultProjectRoadmapPanel, { ProjectRoadmapPanel } from './ProjectRoadmapPanel';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  ProjectRoadmapRegionWidget,
  ProjectRoadmapSidebarWidget,
  ProjectRoadmapStatusBarWidget,
} from '../../mods/ProjectRoadmapRegionWidget';
import { useProjectRoadmapData } from '../../../lib/panels/projectRoadmapData';
import * as projectMemoryIpc from '../../../lib/ipc/projectMemory';
import * as agentCampaignsIpc from '../../../lib/ipc/agentCampaigns';
import * as panelCommands from '../../../lib/panels/panelCommands';
import {
  createEmptyProjectRoadmapSnapshot,
  type ProjectRoadmapSnapshotDto,
} from '../../../lib/ipc/projectRoadmap';

vi.mock('../../../lib/panels/projectRoadmapData', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../lib/panels/projectRoadmapData')>();
  return {
    ...actual,
    useProjectRoadmapData: vi.fn(),
  };
});

vi.mock('../../../lib/ipc/projectMemory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/projectMemory')>();
  return {
    ...actual,
    searchProjectMemory: vi.fn(),
    searchProjectMemoryFiltered: vi.fn(),
    getProjectMemoryObservation: vi.fn(),
    listProjectMemoryReviewQueue: vi.fn(),
    listProjectMemoryConflicts: vi.fn(),
    diagnoseProjectMemory: vi.fn(),
    pinProjectMemoryObservation: vi.fn(),
    markProjectMemoryReviewed: vi.fn(),
    syncProjectMemoryOdds: vi.fn(),
    importProjectMemoryDb: vi.fn(),
  };
});

vi.mock('../../../lib/ipc/agentCampaigns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc/agentCampaigns')>();
  return {
    ...actual,
    draftCampaignFromRoadmap: vi.fn(),
  };
});

function makeSnapshot(
  overrides: Partial<ProjectRoadmapSnapshotDto> = {}
): ProjectRoadmapSnapshotDto {
  return {
    ...createEmptyProjectRoadmapSnapshot('/repo/kite'),
    projectKey: 'kite',
    hasRoadmapFile: true,
    wipLimit: 2,
    activeFocus: ['project-memory'],
    totalModules: 2,
    completedModules: 1,
    activeModules: 1,
    totalOddCount: 3,
    openOddCount: 2,
    totalLinkedTasks: 5,
    openLinkedTasks: 3,
    memoryStats: {
      activeCount: 14,
      lessonCount: 4,
      decisionCount: 5,
      oddCount: 5,
      reviewDueCount: 1,
      relationCount: 6,
      sessionCount: 2,
    },
    modules: [
      {
        slug: 'project-memory',
        title: 'Project Memory & Roadmap',
        status: 'active',
        priority: 'P0',
        inActiveFocus: true,
        definitionOfDone: 'All 5 specs and CDP E2E passing.',
        nextMilestone: 'Wire RightDock region mod',
        totalOdds: 2,
        completedOdds: 0,
        openOdds: 2,
        supersededOdds: 0,
        totalOddTasks: 10,
        completedOddTasks: 6,
        progressPct: 60,
        linkedOdds: [
          {
            slug: 'project-memory-product-owner-and-roadmap',
            title: 'Native Project Memory & Roadmap',
            relativePath: 'odd/tasks/project-memory-product-owner-and-roadmap.md',
            status: 'in-progress',
            progressPct: 60,
            totalTasks: 10,
            completedTasks: 6,
          },
        ],
        taskSummary: { total: 5, open: 2, inProgress: 1, review: 0, done: 2 },
      },
      {
        slug: 'theme-system',
        title: 'Theme & Design System',
        status: 'completed',
        priority: 'P1',
        inActiveFocus: false,
        definitionOfDone: 'Semantic radius and zero hex colors.',
        nextMilestone: null,
        totalOdds: 1,
        completedOdds: 1,
        openOdds: 0,
        supersededOdds: 0,
        totalOddTasks: 4,
        completedOddTasks: 4,
        progressPct: 100,
        linkedOdds: [],
        taskSummary: { total: 0, open: 0, inProgress: 0, review: 0, done: 0 },
      },
    ],
    ...overrides,
  };
}

function mockRoadmapHook(overrides: Partial<ReturnType<typeof useProjectRoadmapData>> = {}) {
  const refresh = overrides.refresh ?? vi.fn().mockResolvedValue(undefined);
  vi.mocked(useProjectRoadmapData).mockReturnValue({
    snapshot: makeSnapshot(),
    resolvedCwd: '/repo/kite',
    loading: false,
    error: null,
    refresh,
    ...overrides,
  });
  return { refresh };
}

describe('ProjectRoadmapPanel', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.mocked(projectMemoryIpc.searchProjectMemory).mockResolvedValue([]);
    vi.mocked(projectMemoryIpc.searchProjectMemoryFiltered).mockResolvedValue({
      projectKey: 'kite',
      allProjects: false,
      count: 0,
      observations: [],
      stats: null,
    });
    vi.mocked(projectMemoryIpc.getProjectMemoryObservation).mockResolvedValue(null);
    vi.mocked(projectMemoryIpc.listProjectMemoryReviewQueue).mockResolvedValue([]);
    vi.mocked(projectMemoryIpc.listProjectMemoryConflicts).mockResolvedValue({
      projectKey: 'kite',
      count: 0,
      judgments: [],
    });
    vi.mocked(projectMemoryIpc.diagnoseProjectMemory).mockResolvedValue(null);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders nested PanelShell, KPI strip, focus pills, and module cards with ODD actions', () => {
    expect(DefaultProjectRoadmapPanel).toBe(ProjectRoadmapPanel);
    mockRoadmapHook();
    const onOpenFile = vi.fn();
    const onInsertPrompt = vi.fn();

    const { container } = render(
      <ProjectRoadmapPanel
        workspaceId="ws-1"
        onOpenFile={onOpenFile}
        onInsertPrompt={onInsertPrompt}
      />
    );

    const shell = screen.getByTestId('project-roadmap-panel');
    expect(shell).toHaveClass('ui-panel-shell', 'ui-panel-shell--nested', 'prm-panel');
    expect(container.querySelector('select')).toBeNull();

    const summary = screen.getByTestId('project-roadmap-summary');
    expect(summary).toHaveTextContent('Foco WIP');
    expect(summary).toHaveTextContent('1/2');
    expect(summary).toHaveTextContent('Módulos');
    expect(summary).toHaveTextContent('1/2');
    expect(summary).toHaveTextContent('ODDs activos');
    expect(summary).toHaveTextContent('Tareas');
    expect(summary).toHaveTextContent('3/5');

    const focusPills = screen.getByTestId('project-roadmap-focus-pills');
    expect(focusPills).toHaveTextContent('project-memory');

    const activeCard = screen.getByTestId('roadmap-module-card-project-memory');
    expect(activeCard).toHaveTextContent('All 5 specs and CDP E2E passing.');
    expect(activeCard).toHaveTextContent('Wire RightDock region mod');
    expect(activeCard).toHaveTextContent('6/10 T · 2/2 ODDs');
    expect(activeCard).toHaveTextContent('Tickets: 2 ab / 1 curso / 2 listos');

    const completedCard = screen.getByTestId('roadmap-module-card-theme-system');
    expect(completedCard).toHaveTextContent('4/4 T · 0/1 ODDs');
    expect(completedCard).not.toHaveTextContent('Tickets:');
    expect(completedCard).not.toHaveTextContent('Abiertas 0');

    const roadmapTab = screen.getByRole('tab', { name: /^Hoja de ruta/i });
    const tabPanel = screen.getByRole('tabpanel');
    expect(roadmapTab).toHaveAttribute('aria-controls', tabPanel.id);
    expect(tabPanel).toHaveAttribute('aria-labelledby', roadmapTab.id);

    fireEvent.click(within(activeCard).getByRole('button', { name: /Abrir \.md/i }));
    expect(onOpenFile).toHaveBeenCalledWith(
      'odd/tasks/project-memory-product-owner-and-roadmap.md'
    );

    fireEvent.click(within(activeCard).getByRole('button', { name: /Continuar/i }));
    expect(onInsertPrompt).toHaveBeenCalledTimes(1);
    expect(onInsertPrompt.mock.calls[0][0]).toContain(
      'odd/tasks/project-memory-product-owner-and-roadmap.md'
    );
    expect(within(activeCard).getByText('Insertado')).toBeInTheDocument();
  });

  it('normalizes in-progress status, strips backticks from ODD titles, scrolls on focus pill, and reports Copiado vs Insertado honestly', async () => {
    const base = makeSnapshot();
    const inProgressSnapshot = makeSnapshot({
      memoryStats: { ...base.memoryStats, activeCount: 0, oddCount: 0 },
      modules: [
        {
          ...base.modules[0],
          status: 'in-progress',
          linkedOdds: [
            {
              ...base.modules[0].linkedOdds[0],
              title: 'Native `kite-ctx` & `ROADMAP.md`',
            },
          ],
        },
        base.modules[1],
      ],
    });
    mockRoadmapHook({ snapshot: inProgressSnapshot });

    const scrollSpy = vi.fn();
    const activeCardProto = HTMLElement.prototype as { scrollIntoView?: (arg?: unknown) => void };
    const origScroll = activeCardProto.scrollIntoView;
    activeCardProto.scrollIntoView = scrollSpy;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    try {
      render(<ProjectRoadmapPanel workspaceId="ws-1" />);

      const memTab = screen.getByRole('tab', { name: /Memoria Base/i });
      expect(memTab).toHaveTextContent('Sin sync');

      const activeCard = screen.getByTestId('roadmap-module-card-project-memory');
      expect(activeCard).toHaveTextContent('Activo');
      expect(activeCard.querySelector('.prm-pill--in-progress')).not.toBeNull();
      expect(activeCard).toHaveTextContent('Native kite-ctx & ROADMAP.md');

      fireEvent.click(within(screen.getByTestId('project-roadmap-focus-pills')).getByRole('button', { name: 'project-memory' }));
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });

      // Without active composer (detail.handled remains false) -> Copiado + clipboard
      const continueBtn = within(activeCard).getByRole('button', { name: /Continuar/i });
      fireEvent.click(continueBtn);
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
      expect(within(activeCard).getByText('Copiado')).toBeInTheDocument();
      const copiedBtn = within(activeCard).getByRole('button', {
        name: 'Prompt copiado al portapapeles (sin chat activo)',
      });
      expect(copiedBtn).toHaveAttribute('title', 'Prompt copiado al portapapeles (sin chat activo)');

      // With active composer setting detail.handled = true -> Insertado
      const onInsertEvent = (ev: Event) => {
        const detail = (ev as CustomEvent<{ handled?: boolean }>).detail;
        if (detail) detail.handled = true;
      };
      window.addEventListener('kite:insert-prompt', onInsertEvent);
      try {
        fireEvent.click(copiedBtn);
        expect(within(activeCard).getByText('Insertado')).toBeInTheDocument();
      } finally {
        window.removeEventListener('kite:insert-prompt', onInsertEvent);
      }
    } finally {
      rafSpy.mockRestore();
      activeCardProto.scrollIntoView = origScroll;
    }
  });

  it('switches to Memoria Base tab, searches FTS5, pins, marks reviewed, syncs ODDs, and imports SQLite', async () => {
    const { refresh } = mockRoadmapHook();

    const obs = {
      id: 99,
      title: 'FTS5 Sanitization Rule',
      content: 'Quote hyphenated tokens in MATCH expressions.',
      obsType: 'decision',
      topicKey: 'architecture/fts5-quoting',
      sourceRef: 'odd/tasks/context-engine.md',
      pinned: false,
      status: 'needs_review',
      revisionCount: 3,
      needsReview: true,
    };

    vi.mocked(projectMemoryIpc.searchProjectMemoryFiltered).mockResolvedValue({
      projectKey: 'kite',
      allProjects: false,
      count: 1,
      observations: [obs],
      stats: null,
    });
    vi.mocked(projectMemoryIpc.getProjectMemoryObservation).mockResolvedValue({
      ...obs,
      versions: [{ revision: 1, title: 'v1' }, { revision: 2, title: 'v2' }],
      relations: [
        {
          id: 7,
          sourceId: 99,
          targetId: 12,
          relation: 'supersedes',
          targetTitle: 'Legacy LIKE Search',
        },
      ],
    } as unknown as projectMemoryIpc.ProjectMemoryObservationDto);
    vi.mocked(projectMemoryIpc.listProjectMemoryReviewQueue).mockResolvedValue([obs]);
    vi.mocked(projectMemoryIpc.pinProjectMemoryObservation).mockResolvedValue({
      ok: true,
      pinned: true,
    });
    vi.mocked(projectMemoryIpc.markProjectMemoryReviewed).mockResolvedValue({ ok: true });
    vi.mocked(projectMemoryIpc.syncProjectMemoryOdds)
      .mockResolvedValueOnce({
        ok: true,
        syncedCount: 15,
      })
      .mockResolvedValueOnce({
        ok: true,
        addedCount: 0,
        updatedCount: 0,
        skippedFiles: 12,
      });
    vi.mocked(projectMemoryIpc.importProjectMemoryDb).mockResolvedValue({
      ok: true,
      importedCount: 12,
      skippedCount: 2,
    });

    const onOpenFile = vi.fn();
    render(<ProjectRoadmapPanel workspaceId="ws-1" onOpenFile={onOpenFile} />);

    fireEvent.click(screen.getByRole('tab', { name: /Memoria Base/i }));

    const card = await screen.findByTestId('pm-obs-card-99');
    expect(card).toHaveTextContent('FTS5 Sanitization Rule');
    expect(card).toHaveTextContent('architecture/fts5-quoting');
    expect(card).toHaveTextContent('rev 3');
    expect(card).toHaveTextContent('Revisión pendiente');

    // Expand observation detail & graph lazily
    fireEvent.click(within(card).getByRole('button', { name: /Ver detalle \/ grafo/i }));
    const detailBlock = await within(card).findByTestId('pm-obs-detail-99');
    expect(projectMemoryIpc.getProjectMemoryObservation).toHaveBeenCalledWith(99);
    expect(detailBlock).toHaveTextContent('Revisiones: 3 · Historial: 2');
    expect(detailBlock).toHaveTextContent('supersedes');
    expect(detailBlock).toHaveTextContent('Legacy LIKE Search');
    fireEvent.click(within(detailBlock).getByRole('button', { name: /Abrir \.md/i }));
    expect(onOpenFile).toHaveBeenCalledWith('odd/tasks/context-engine.md');

    fireEvent.click(within(card).getByRole('button', { name: /Fijar/i }));
    await waitFor(() => {
      expect(projectMemoryIpc.pinProjectMemoryObservation).toHaveBeenCalledWith(99, true);
    });

    fireEvent.click(within(card).getByRole('button', { name: /Marcar revisada/i }));
    await waitFor(() => {
      expect(projectMemoryIpc.markProjectMemoryReviewed).toHaveBeenCalledWith(99);
    });

    const searchBox = screen.getByRole('searchbox', { name: 'Buscar en memoria del proyecto' });
    fireEvent.change(searchBox, { target: { value: 'fts5' } });
    await waitFor(() => {
      expect(projectMemoryIpc.searchProjectMemoryFiltered).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: '/repo/kite', query: 'fts5', scope: 'project', allProjects: false })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
    expect(searchBox).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: /Revisión/i }));
    await waitFor(() => {
      expect(projectMemoryIpc.listProjectMemoryReviewQueue).toHaveBeenCalledWith('/repo/kite', 50);
    });

    fireEvent.click(screen.getByTestId('pm-sync-odds-btn'));
    await waitFor(() => {
      expect(projectMemoryIpc.syncProjectMemoryOdds).toHaveBeenCalledWith('/repo/kite', false);
      expect(screen.getByTestId('pm-notice')).toHaveTextContent('15 registros');
    });
    expect(refresh).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('pm-sync-odds-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('pm-notice')).toHaveTextContent(
        'Sincronización al día (12 archivos sin cambios).'
      );
    });

    fireEvent.click(screen.getByTestId('pm-import-toggle'));
    fireEvent.change(screen.getByLabelText('Ruta a base SQLite'), {
      target: { value: 'C:\\backup\\memory.db' },
    });
    fireEvent.click(within(screen.getByTestId('pm-import-panel')).getByRole('button', { name: 'Importar' }));

    await waitFor(() => {
      expect(projectMemoryIpc.importProjectMemoryDb).toHaveBeenCalledWith({
        dbPath: 'C:\\backup\\memory.db',
        cwd: '/repo/kite',
        sourceProject: null,
      });
      expect(screen.getByTestId('pm-notice')).toHaveTextContent('12 importadas');
    });
  });

  it('renders error alert when roadmap scan fails', () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mockRoadmapHook({ error: 'ROADMAP.md parse failure', refresh });

    render(<ProjectRoadmapPanel />);
    const alert = screen.getByTestId('project-roadmap-error');
    expect(alert).toHaveTextContent('ROADMAP.md parse failure');
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('switches live between en and es locales across Roadmap and Base Memory tabs', () => {
    mockRoadmapHook();
    act(() => {
      resetAppLocaleForTests('en');
    });

    render(<ProjectRoadmapPanel workspaceId="ws-1" />);

    expect(screen.getByRole('tab', { name: /^Roadmap/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Base Memory/i })).toBeInTheDocument();
    const summary = screen.getByTestId('project-roadmap-summary');
    expect(summary).toHaveTextContent('WIP Focus');
    expect(summary).toHaveTextContent('Modules');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: /^Hoja de ruta/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Memoria base/i })).toBeInTheDocument();
    expect(summary).toHaveTextContent('Foco WIP');
    expect(summary).toHaveTextContent('Módulos');
  });

  it('drafts a campaign from a non-completed module and dispatches kite:open-campaigns', async () => {
    mockRoadmapHook();
    vi.mocked(agentCampaignsIpc.draftCampaignFromRoadmap).mockResolvedValueOnce({
      campaign: { id: 'camp-roadmap-1' } as any,
      started: false,
    });
    const openEvents: Array<{ campaignId?: string }> = [];
    const onOpenCampaigns = (ev: Event) => {
      openEvents.push((ev as CustomEvent<{ campaignId?: string }>).detail);
    };
    window.addEventListener('kite:open-campaigns', onOpenCampaigns);

    try {
      render(<ProjectRoadmapPanel workspaceId="ws-1" initialTab="roadmap" />);

      const launchBtn = screen.getByTestId('roadmap-create-campaign-project-memory');
      expect(launchBtn).toHaveTextContent('Campaña');
      expect(screen.queryByTestId('roadmap-create-campaign-theme-system')).not.toBeInTheDocument();

      fireEvent.click(launchBtn);

      await waitFor(() => {
        expect(agentCampaignsIpc.draftCampaignFromRoadmap).toHaveBeenCalledWith({
          workspaceId: 'ws-1',
          moduleSlug: 'project-memory',
          requestApproval: false,
        });
        expect(launchBtn).toHaveTextContent('Campaña lista');
        expect(openEvents).toEqual([{ campaignId: 'camp-roadmap-1' }]);
      });
    } finally {
      window.removeEventListener('kite:open-campaigns', onOpenCampaigns);
    }
  });
});

describe('ProjectRoadmapRegionWidget', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders sidebar widget and opens project-roadmap panel via callback or RightDock command', () => {
    mockRoadmapHook();
    const onOpenPanel = vi.fn();

    render(<ProjectRoadmapSidebarWidget workspaceId="ws-1" onOpenPanel={onOpenPanel} />);
    const sidebar = screen.getByTestId('project-roadmap-sidebar-widget');
    expect(sidebar).toHaveTextContent('Roadmap');
    expect(sidebar).toHaveTextContent('WIP 1/2');
    expect(sidebar).toHaveTextContent('Project Memory & Roadmap');
    expect(sidebar).toHaveTextContent('60%');

    fireEvent.click(screen.getByTitle('Abrir Project Roadmap'));
    expect(onOpenPanel).toHaveBeenCalledTimes(1);

    const openSpy = vi
      .spyOn(panelCommands, 'openPanelInRegion')
      .mockReturnValue({ ok: false, reason: 'unknown-panel', command: { type: 'panel.open', panelId: 'project-roadmap' } });
    render(<ProjectRoadmapRegionWidget region="sidebar" workspaceId="ws-1" />);
    const buttons = screen.getAllByTitle('Abrir Project Roadmap');
    fireEvent.click(buttons[buttons.length - 1]);
    expect(openSpy).toHaveBeenCalledWith('project-roadmap', 'right-dock', {
      source: 'project-roadmap-widget',
    });
    openSpy.mockRestore();
  });

  it('renders right-dock widget with WIP pill, module cards, Abrir .md, and Roadmap/Memoria Base buttons', () => {
    mockRoadmapHook();
    const onOpenPanel = vi.fn();
    const onOpenFile = vi.fn();

    render(
      <ProjectRoadmapRegionWidget
        region="right-dock"
        workspaceId="ws-1"
        onOpenPanel={onOpenPanel}
        onOpenFile={onOpenFile}
      />
    );

    const dockWidget = screen.getByTestId('project-roadmap-rightdock-widget');
    expect(dockWidget).toHaveTextContent('Project Roadmap');
    expect(dockWidget).toHaveTextContent('WIP 1/2');
    expect(dockWidget).toHaveTextContent('Project Memory & Roadmap');
    expect(dockWidget).toHaveTextContent('60%');

    fireEvent.click(screen.getByTestId('prm-rightdock-open-project-memory'));
    expect(onOpenFile).toHaveBeenCalledWith(
      'odd/tasks/project-memory-product-owner-and-roadmap.md'
    );

    fireEvent.click(within(dockWidget).getByRole('button', { name: /Abrir Roadmap completo/i }));
    expect(onOpenPanel).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dockWidget).getByRole('button', { name: /Memoria Base/i }));
    expect(onOpenPanel).toHaveBeenCalledTimes(2);
  });

  it('renders status-bar chip with module and WIP counts', () => {
    mockRoadmapHook();
    const onOpenPanel = vi.fn();

    render(<ProjectRoadmapStatusBarWidget workspaceId="ws-1" onOpenPanel={onOpenPanel} />);
    const pill = screen.getByTestId('project-roadmap-statusbar-pill');
    expect(pill).toHaveTextContent('Roadmap: 1/2 módulos · WIP 1/2');
    fireEvent.click(pill);
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
  });
});
