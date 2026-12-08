import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PlansBoardStageDefault, { PlansBoardStage } from './PlansBoardStage';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type {
  PlansBoardColumns,
  UsePlansBoardDataResult,
} from '../../../lib/stages/plansBoardData';

const usePlansBoardDataMock = vi.fn<(workspacePath?: string | null) => UsePlansBoardDataResult>();

vi.mock('../../../lib/stages/plansBoardData', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/stages/plansBoardData')>();
  return {
    ...actual,
    usePlansBoardData: (workspacePath?: string | null) => usePlansBoardDataMock(workspacePath),
  };
});

function createSampleColumns(): PlansBoardColumns {
  return {
    pending: [
      {
        id: 'ticket:KT-101',
        title: 'Audit workspace stage shortcuts',
        source: 'ticket',
        column: 'pending',
        completedChecks: 0,
        totalChecks: 0,
        statusLabel: 'To Do',
        path: 'odd/tasks/shortcuts.md',
        threadId: 'thread-pending-1',
        updatedAtMs: 1_700_000_010_000,
        engine: 'kite-worker',
      },
    ],
    'in-progress': [
      {
        id: 'spec:workspace-stage-registry',
        title: 'Workspace Stage Registry & Modes',
        source: 'spec',
        column: 'in-progress',
        completedChecks: 3,
        totalChecks: 6,
        statusLabel: 'in_progress',
        path: 'odd/tasks/workspace-stage-registry-and-modes.md',
        threadId: null,
        updatedAtMs: 1_700_000_020_000,
        engine: 'gemini-4',
      },
      {
        id: 'ticket:KT-102',
        title: 'Wire Command Center live telemetry',
        source: 'ticket',
        column: 'in-progress',
        completedChecks: 0,
        totalChecks: 0,
        statusLabel: 'In Progress',
        path: null,
        threadId: 'thread-active-2',
        updatedAtMs: 1_700_000_015_000,
        engine: 'antigravity',
      },
    ],
    done: [
      {
        id: 'spec:quality-gate-v2',
        title: 'Quality Gate Design Enforcement',
        source: 'spec',
        column: 'done',
        completedChecks: 4,
        totalChecks: 4,
        statusLabel: 'verified',
        path: 'odd/tasks/quality-gate-v2.md',
        threadId: null,
        updatedAtMs: 1_700_000_005_000,
        engine: null,
      },
    ],
  };
}

function createHookState(
  overrides: Partial<UsePlansBoardDataResult> = {}
): UsePlansBoardDataResult {
  const columns = overrides.columns ?? createSampleColumns();
  const totalCount =
    overrides.totalCount ??
    columns.pending.length + columns['in-progress'].length + columns.done.length;

  return {
    columns,
    totalCount,
    loading: false,
    error: null,
    refresh: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('PlansBoardStage', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    usePlansBoardDataMock.mockReset();
    usePlansBoardDataMock.mockReturnValue(createHookState());
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('exports both named and default PlansBoardStage for React.lazy', () => {
    expect(PlansBoardStageDefault).toBe(PlansBoardStage);
  });

  it('renders header metadata and all three Kanban columns with items and counts', () => {
    const onCloseStage = vi.fn();

    render(
      <PlansBoardStage
        workspacePath="C:/Users/PC/Desktop/Proyectos/kite"
        workspaceName="kite"
        onCloseStage={onCloseStage}
      />
    );

    expect(screen.getByRole('heading', { name: 'Plans & Tasks Board' })).toBeInTheDocument();
    expect(screen.getByTestId('plans-board-workspace-pill')).toHaveTextContent('kite');
    expect(screen.getByTestId('plans-board-total-badge')).toHaveTextContent('4 items');
    expect(usePlansBoardDataMock).toHaveBeenCalledWith('C:/Users/PC/Desktop/Proyectos/kite');

    const pendingCol = screen.getByTestId('plans-column-pending');
    const inProgressCol = screen.getByTestId('plans-column-in-progress');
    const doneCol = screen.getByTestId('plans-column-done');

    expect(within(pendingCol).getByTestId('plans-column-count-pending')).toHaveTextContent('1');
    expect(within(pendingCol).getByText('Audit workspace stage shortcuts')).toBeInTheDocument();

    expect(within(inProgressCol).getByTestId('plans-column-count-in-progress')).toHaveTextContent(
      '2'
    );
    expect(within(inProgressCol).getByText('Workspace Stage Registry & Modes')).toBeInTheDocument();
    expect(within(inProgressCol).getByText('Wire Command Center live telemetry')).toBeInTheDocument();

    expect(within(doneCol).getByTestId('plans-column-count-done')).toHaveTextContent('1');
    expect(within(doneCol).getByText('Quality Gate Design Enforcement')).toBeInTheDocument();

    // Design gate invariant: zero raw <select> elements
    expect(document.querySelector('select')).toBeNull();
  });

  it('filters cards by search query and segmented source filter pills', () => {
    render(<PlansBoardStage onCloseStage={vi.fn()} />);

    const sourceGroup = screen.getByRole('group', { name: 'Filter by source' });
    const tasksPill = within(sourceGroup).getByRole('button', { name: /Tasks/i });
    const specsPill = within(sourceGroup).getByRole('button', { name: /Specs/i });
    const allPill = within(sourceGroup).getByRole('button', { name: /All/i });

    expect(allPill).toHaveAttribute('aria-pressed', 'true');

    // Filter to Tasks only
    fireEvent.click(tasksPill);
    expect(tasksPill).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Audit workspace stage shortcuts')).toBeInTheDocument();
    expect(screen.getByText('Wire Command Center live telemetry')).toBeInTheDocument();
    expect(screen.queryByText('Workspace Stage Registry & Modes')).not.toBeInTheDocument();
    expect(screen.queryByText('Quality Gate Design Enforcement')).not.toBeInTheDocument();
    expect(screen.getByTestId('plans-board-total-badge')).toHaveTextContent('2 / 4 items');

    // Filter to Specs only
    fireEvent.click(specsPill);
    expect(specsPill).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Workspace Stage Registry & Modes')).toBeInTheDocument();
    expect(screen.getByText('Quality Gate Design Enforcement')).toBeInTheDocument();
    expect(screen.queryByText('Audit workspace stage shortcuts')).not.toBeInTheDocument();

    // Combine with search query
    const searchInput = screen.getByRole('searchbox', { name: 'Search plans and tasks' });
    fireEvent.change(searchInput, { target: { value: 'verified' } });
    expect(screen.getByText('Quality Gate Design Enforcement')).toBeInTheDocument();
    expect(screen.queryByText('Workspace Stage Registry & Modes')).not.toBeInTheDocument();

    // Reset filters restores all 4 items
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(allPill).toHaveAttribute('aria-pressed', 'true');
    expect(searchInput).toHaveValue('');
    expect(screen.getByTestId('plans-board-total-badge')).toHaveTextContent('4 items');
  });

  it('renders checklist progress bars only for items with totalChecks > 0', () => {
    render(<PlansBoardStage onCloseStage={vi.fn()} />);

    const progressBars = screen.getAllByRole('progressbar');
    expect(progressBars).toHaveLength(2);

    const activeSpecBar = screen.getByRole('progressbar', {
      name: 'Workspace Stage Registry & Modes checklist progress',
    });
    expect(activeSpecBar).toHaveAttribute('aria-valuenow', '3');
    expect(activeSpecBar).toHaveAttribute('aria-valuemax', '6');
    expect(activeSpecBar).toHaveStyle({ width: '50%' });
    expect(screen.getByText('3/6 checks')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();

    const doneSpecBar = screen.getByRole('progressbar', {
      name: 'Quality Gate Design Enforcement checklist progress',
    });
    expect(doneSpecBar).toHaveAttribute('aria-valuenow', '4');
    expect(doneSpecBar).toHaveAttribute('aria-valuemax', '4');
    expect(doneSpecBar).toHaveStyle({ width: '100%' });
  });

  it('invokes onOpenThread, onOpenCommandCenter, refresh, and onCloseStage callbacks', () => {
    const refreshMock = vi.fn(async () => undefined);
    usePlansBoardDataMock.mockReturnValue(createHookState({ refresh: refreshMock }));

    const onOpenThread = vi.fn();
    const onOpenCommandCenter = vi.fn();
    const onCloseStage = vi.fn();

    render(
      <PlansBoardStage
        onOpenThread={onOpenThread}
        onOpenCommandCenter={onOpenCommandCenter}
        onCloseStage={onCloseStage}
      />
    );

    const card = screen.getByTestId('plan-card-ticket:KT-102');
    fireEvent.click(within(card).getByRole('button', { name: /Open thread/i }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-active-2');

    fireEvent.click(screen.getByRole('button', { name: /Command Center/i }));
    expect(onOpenCommandCenter).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh plans board' }));
    expect(refreshMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Back to Workspace/i }));
    expect(onCloseStage).toHaveBeenCalledTimes(1);
  });

  it('displays warning/error banner with working Retry button when error is present', () => {
    const refreshMock = vi.fn(async () => undefined);
    usePlansBoardDataMock.mockReturnValue(
      createHookState({
        error: 'Partial data loaded: failed to load ODD specs (Permission denied)',
        refresh: refreshMock,
      })
    );

    render(<PlansBoardStage onCloseStage={vi.fn()} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(
      'Partial data loaded: failed to load ODD specs (Permission denied)'
    );

    fireEvent.click(within(alert).getByRole('button', { name: /Retry/i }));
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it('renders loading skeleton while initial load is in flight and empty states when board is empty', () => {
    const emptyCols: PlansBoardColumns = { pending: [], 'in-progress': [], done: [] };

    usePlansBoardDataMock.mockReturnValue(
      createHookState({
        columns: emptyCols,
        totalCount: 0,
        loading: true,
      })
    );

    const { rerender } = render(<PlansBoardStage onCloseStage={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Loading tasks and specification plans…'
    );

    usePlansBoardDataMock.mockReturnValue(
      createHookState({
        columns: emptyCols,
        totalCount: 0,
        loading: false,
      })
    );

    rerender(<PlansBoardStage onCloseStage={vi.fn()} />);
    expect(screen.getByText('No pending items')).toBeInTheDocument();
    expect(screen.getByText('Nothing in progress')).toBeInTheDocument();
    expect(screen.getByText('No completed items yet')).toBeInTheDocument();
  });

  it('couples Master-Detail clicks to bottom-drawer panels for ODD specs and Task cards', async () => {
    const { PANEL_COMMAND_EVENT } = await import('../../../lib/panels/panelCommands');
    const { OPEN_RIGHT_DOCK_FILE_EVENT } = await import('../../../lib/filePreviewNav');

    const panelEvents: CustomEvent[] = [];
    const fileEvents: CustomEvent[] = [];
    const onPanel = (ev: Event) => panelEvents.push(ev as CustomEvent);
    const onFile = (ev: Event) => fileEvents.push(ev as CustomEvent);

    window.addEventListener(PANEL_COMMAND_EVENT, onPanel);
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFile);

    try {
      render(
        <PlansBoardStage
          workspacePath="C:/Users/PC/Desktop/Proyectos/kite"
          workspaceName="kite"
          onOpenThread={vi.fn()}
          onCloseStage={vi.fn()}
        />
      );

      // Clicking an ODD spec card invokes odd-tracker in bottom-drawer and opens its .md file
      const specCard = screen.getByTestId('plan-card-spec:workspace-stage-registry');
      fireEvent.click(specCard);
      expect(specCard).toHaveAttribute('data-selected', 'true');

      expect(
        panelEvents.some(
          (ev) =>
            ev.detail?.type === 'panel.open' &&
            ev.detail?.panelId === 'odd-tracker' &&
            ev.detail?.region === 'bottom-drawer'
        )
      ).toBe(true);
      expect(
        panelEvents.some(
          (ev) =>
            ev.detail?.type === 'panel.open' &&
            ev.detail?.panelId === 'files' &&
            ev.detail?.region === 'bottom-drawer' &&
            ev.detail?.payload?.candidate === 'odd/tasks/workspace-stage-registry-and-modes.md'
        )
      ).toBe(true);
      expect(fileEvents).toHaveLength(1);
      expect(fileEvents[0].detail?.candidate).toBe(
        'odd/tasks/workspace-stage-registry-and-modes.md'
      );

      // Clicking a Task card without path opens diffs preview in bottom-drawer
      panelEvents.length = 0;
      const taskCard = screen.getByTestId('plan-card-ticket:KT-102');
      fireEvent.click(taskCard);
      expect(taskCard).toHaveAttribute('data-selected', 'true');
      expect(
        panelEvents.some(
          (ev) =>
            ev.detail?.type === 'panel.open' &&
            ev.detail?.panelId === 'diffs' &&
            ev.detail?.region === 'bottom-drawer' &&
            ev.detail?.payload?.threadId === 'thread-active-2'
        )
      ).toBe(true);
    } finally {
      window.removeEventListener(PANEL_COMMAND_EVENT, onPanel);
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onFile);
    }
  });

  it('switches live between en and es locales', () => {
    render(<PlansBoardStage onCloseStage={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Plans & Tasks Board' })).toBeInTheDocument();
    expect(screen.getByTestId('plans-board-total-badge')).toHaveTextContent('4 items');
    expect(screen.getByRole('heading', { name: 'In Progress' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: 'Tablero de planes y tareas' })).toBeInTheDocument();
    expect(screen.getByTestId('plans-board-total-badge')).toHaveTextContent('4 elementos');
    expect(screen.getByRole('heading', { name: 'En curso' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Volver al espacio/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('heading', { name: 'Plans & Tasks Board' })).toBeInTheDocument();
  });
});
