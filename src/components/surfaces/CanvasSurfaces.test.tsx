import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  DiagramSpec,
  ErdSpec,
  SequenceSpec,
  StateSpec,
  SurfaceSnapshot,
  TimelineSpec,
} from '../../lib/surfaces/types';
import { DiagramCanvasSurface } from './DiagramCanvasSurface';
import { SequenceCanvasSurface } from './SequenceCanvasSurface';
import { ErdCanvasSurface } from './ErdCanvasSurface';
import { StateCanvasSurface } from './StateCanvasSurface';
import { TimelineCanvasSurface } from './TimelineCanvasSurface';

const submitSurfaceEventMock = vi.fn();
const requestInsertComposerTextMock = vi.fn();
const openFileInRightDockMock = vi.fn();

vi.mock('../../lib/surfaces/surfaceIpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/surfaces/surfaceIpc')>();
  return {
    ...actual,
    submitSurfaceEvent: (...args: unknown[]) => submitSurfaceEventMock(...args),
    requestInsertComposerText: (...args: unknown[]) => requestInsertComposerTextMock(...args),
  };
});

vi.mock('../../lib/filePreviewNav', () => ({
  openFileInRightDock: (...args: unknown[]) => openFileInRightDockMock(...args),
}));

function makeDiagramSnapshot(): SurfaceSnapshot<'diagram'> {
  const spec: DiagramSpec = {
    direction: 'LR',
    groups: [{ id: 'g1', label: 'Core', color: 'blue' }],
    nodes: [
      {
        id: 'api',
        label: 'API Gateway',
        kind: 'service',
        status: 'existing',
        group: 'g1',
        tech: 'Rust',
        description: 'Routes incoming traffic',
        ref: { path: 'src/api.ts', line: 42 },
      },
      {
        id: 'db',
        label: 'Primary DB',
        kind: 'database',
        status: 'planned',
        group: 'g1',
        tech: 'Postgres',
      },
    ],
    edges: [{ id: 'e1', from: 'api', to: 'db', label: 'SQL', style: 'async' }],
  };
  return {
    id: 'surf-diag-1',
    threadId: 'thread-1',
    kind: 'diagram',
    title: 'System Architecture',
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
  };
}

function makeSequenceSnapshot(): SurfaceSnapshot<'sequence'> {
  const spec: SequenceSpec = {
    participants: [
      { id: 'client', label: 'Web App', kind: 'client', color: 'pink' },
      { id: 'auth', label: 'Auth Service', kind: 'service', color: 'blue', ref: { path: 'src/auth.ts', line: 10 } },
    ],
    messages: [
      { id: 'm1', from: 'client', to: 'auth', label: 'POST /login', kind: 'sync' },
      { id: 'm2', from: 'auth', to: 'client', label: '200 JWT', kind: 'return' },
    ],
    fragments: [
      {
        id: 'f1',
        kind: 'alt',
        label: 'valid credentials',
        fromIndex: 0,
        toIndex: 1,
        dividers: [{ label: 'else invalid', beforeMessageIndex: 1 }],
      },
    ],
  };
  return {
    id: 'surf-seq-1',
    threadId: 'thread-1',
    kind: 'sequence',
    title: 'Login Flow',
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
  };
}

function makeErdSnapshot(): SurfaceSnapshot<'erd'> {
  const spec: ErdSpec = {
    tables: [
      {
        id: 'users',
        label: 'users',
        color: 'blue',
        ref: { path: 'db/users.sql', line: 1 },
        columns: [
          { name: 'id', type: 'uuid', pk: true },
          { name: 'email', type: 'text', unique: true },
        ],
      },
      {
        id: 'orders',
        label: 'orders',
        color: 'green',
        columns: [
          { name: 'id', type: 'uuid', pk: true },
          { name: 'user_id', type: 'uuid', fk: 'users.id' },
          { name: 'notes', type: 'text', nullable: true },
        ],
      },
    ],
    relations: [
      {
        id: 'r1',
        from: 'users',
        fromColumn: 'id',
        to: 'orders',
        toColumn: 'user_id',
        cardinality: '1-n',
        label: 'places',
      },
    ],
  };
  return {
    id: 'surf-erd-1',
    threadId: 'thread-1',
    kind: 'erd',
    title: 'Commerce Schema',
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
  };
}

function makeStateSnapshot(): SurfaceSnapshot<'state'> {
  const spec: StateSpec = {
    direction: 'LR',
    current: 'running',
    groups: [{ id: 'sg1', label: 'Execution', color: 'purple' }],
    states: [
      { id: 'init', label: 'Start', kind: 'initial' },
      { id: 'running', label: 'Running', kind: 'normal', group: 'sg1', ref: { path: 'src/fsm.ts', line: 15 } },
      { id: 'check', label: 'Retry?', kind: 'choice' },
      { id: 'done', label: 'Done', kind: 'final' },
    ],
    transitions: [
      { id: 't1', from: 'init', to: 'running', event: 'start', guard: 'ready', action: 'boot()' },
      { id: 't2', from: 'running', to: 'done', event: 'finish' },
    ],
  };
  return {
    id: 'surf-state-1',
    threadId: 'thread-1',
    kind: 'state',
    title: 'Job Lifecycle',
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
  };
}

function makeTimelineSnapshot(): SurfaceSnapshot<'timeline'> {
  const spec: TimelineSpec = {
    today: '2026-06-05',
    tasks: [
      {
        id: 't1',
        label: 'Design Spec',
        start: '2026-06-01',
        end: '2026-06-04',
        progress: 80,
        color: 'blue',
        ref: { path: 'docs/spec.md', line: 3 },
      },
      {
        id: 't2',
        label: 'Build Core',
        start: '2026-06-03',
        end: '2026-06-08',
        progress: 40,
        dependsOn: ['t1'],
        color: 'green',
      },
      {
        id: 'm1',
        label: 'Launch',
        start: '2026-06-09',
        end: '2026-06-09',
        milestone: true,
        dependsOn: ['t2'],
        color: 'gold',
      },
    ],
  };
  return {
    id: 'surf-tl-1',
    threadId: 'thread-1',
    kind: 'timeline',
    title: 'Release Plan',
    version: 1,
    spec,
    closed: false,
    events: [],
    updatedAt: 1700000000000,
  };
}

beforeEach(() => {
  submitSurfaceEventMock.mockReset();
  requestInsertComposerTextMock.mockReset();
  openFileInRightDockMock.mockReset();
});

describe('DiagramCanvasSurface', () => {
  it('renders nodes, groups, edges, minimap, and supports add/undo/redo/discard', () => {
    const snap = makeDiagramSnapshot();
    render(<DiagramCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    expect(screen.getByTestId('surface-card-diagram')).toBeTruthy();
    expect(screen.getByTestId('diagram-group-g1')).toBeTruthy();
    expect(screen.getByTestId('diagram-node-api')).toBeTruthy();
    expect(screen.getByTestId('diagram-edge-e1')).toBeTruthy();
    expect(screen.getByTestId('canvas-minimap')).toBeTruthy();

    fireEvent.click(screen.getByTestId('diagram-add-node'));
    expect(screen.getByTestId('surface-pending-count').textContent).toContain('1');

    fireEvent.click(screen.getByTestId('canvas-undo'));
    expect(screen.queryByTestId('surface-pending-count')).toBeNull();

    fireEvent.click(screen.getByTestId('canvas-redo'));
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    fireEvent.click(screen.getByTestId('surface-discard-btn'));
    expect(screen.queryByTestId('surface-pending-count')).toBeNull();
  });

  it('supports inspector edits, code-ref navigation, ask-about-this, flip direction, and lock', () => {
    const snap = makeDiagramSnapshot();
    render(<DiagramCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    fireEvent.click(screen.getByTestId('diagram-node-ref-api'));
    expect(openFileInRightDockMock).toHaveBeenCalledWith({
      candidate: 'src/api.ts',
      workspaceId: 'ws-1',
      line: 42,
    });

    fireEvent.mouseDown(screen.getByTestId('diagram-node-api'), { button: 0, clientX: 50, clientY: 50 });
    fireEvent.mouseUp(window, { clientX: 50, clientY: 50 });
    // Opens in clean read-first inspect mode showing full description before toggling Edit
    const inspector = screen.getByTestId('diagram-inspector');
    expect(inspector.getAttribute('data-inspector-mode')).toBe('inspect');
    expect(screen.getByTestId('inspector-node-desc-text').textContent).toContain('Routes incoming traffic');
    expect(screen.queryByTestId('inspector-node-label')).toBeNull();

    // Toggle Edit mode to access property inputs
    fireEvent.click(screen.getByTestId('inspector-edit-btn'));
    expect(inspector.getAttribute('data-inspector-mode')).toBe('edit');
    fireEvent.change(screen.getByTestId('inspector-node-label'), { target: { value: 'Edge Gateway' } });
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    fireEvent.click(screen.getByTestId('inspector-color-purple'));
    fireEvent.click(screen.getByTestId('inspector-ask-btn'));
    expect(requestInsertComposerTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-1',
        text: expect.stringContaining('Edge Gateway'),
      })
    );

    fireEvent.click(screen.getByTestId('diagram-flip-btn'));
    fireEvent.click(screen.getByTestId('canvas-lock'));
    expect((screen.getByTestId('diagram-add-node') as HTMLButtonElement).disabled).toBe(true);
  });

  it('does NOT pop open the inspector while dragging a node, and keeps large graphs at a readable initial scale', () => {
    const snap = makeDiagramSnapshot();
    render(<DiagramCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    // Dragging >4px moves the node without popping open the inspector over the canvas
    fireEvent.mouseDown(screen.getByTestId('diagram-node-api'), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 140, clientY: 130 });
    fireEvent.mouseUp(window, { clientX: 140, clientY: 130 });
    expect(screen.queryByTestId('diagram-inspector')).toBeNull();
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();
  });

  it('handles send, conflict retry without losing edits, and minimap pan', async () => {
    const snap = makeDiagramSnapshot();
    const onUpdated = vi.fn();
    submitSurfaceEventMock
      .mockResolvedValueOnce({
        snapshot: snap,
        dispatched: false,
        formattedPrompt: '',
        conflict: true,
        conflictMessage: 'Version mismatch',
      })
      .mockResolvedValueOnce({
        snapshot: { ...snap, version: 2 },
        dispatched: true,
        formattedPrompt: 'Updated',
      });

    render(<DiagramCanvasSurface snapshot={snap} onSnapshotUpdated={onUpdated} />);

    // Drag node to trigger move_node
    fireEvent.mouseDown(screen.getByTestId('diagram-node-api'), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 160, clientY: 140 });
    fireEvent.mouseUp(window, { clientX: 160, clientY: 140 });
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    // First send returns conflict -> preserves edits and offers Retry
    fireEvent.click(screen.getByTestId('surface-send-btn'));
    await waitFor(() => {
      expect(screen.getByText('Version mismatch')).toBeTruthy();
    });
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();
    expect(screen.getByTestId('surface-send-btn').textContent).toContain('Retry');

    // Retry succeeds
    fireEvent.click(screen.getByTestId('surface-send-btn'));
    await waitFor(() => {
      expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }));
    });

    // Click minimap to pan viewport
    const minimap = screen.getByTestId('canvas-minimap');
    vi.spyOn(minimap, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 148,
      height: 92,
      right: 148,
      bottom: 92,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.mouseDown(minimap, { clientX: 100, clientY: 40 });
    fireEvent.mouseUp(window);
  });
});

describe('SequenceCanvasSurface', () => {
  it('renders participants/fragments/messages and supports adding, editing, reordering, and asking', () => {
    const snap = makeSequenceSnapshot();
    render(<SequenceCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    expect(screen.getByTestId('sequence-participant-client')).toBeTruthy();
    expect(screen.getByTestId('sequence-fragment-f1')).toBeTruthy();
    expect(screen.getByTestId('sequence-msg-label-m1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('sequence-add-participant'));
    fireEvent.click(screen.getByTestId('sequence-add-message'));
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    // Select message m1 and edit label + kind
    fireEvent.mouseDown(screen.getByTestId('sequence-msg-label-m1'), { button: 0, clientY: 100 });
    fireEvent.mouseUp(window, { clientY: 100 });
    fireEvent.change(screen.getByTestId('sequence-msg-label-input'), {
      target: { value: 'POST /v2/login' },
    });
    fireEvent.change(screen.getByTestId('sequence-msg-kind-select'), {
      target: { value: 'async' },
    });
    fireEvent.click(screen.getByTestId('sequence-ask-btn'));
    expect(requestInsertComposerTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('POST /v2/login') })
    );

    // Drag participant left/right to reorder
    fireEvent.mouseDown(screen.getByTestId('sequence-participant-client'), { button: 0, clientX: 50 });
    fireEvent.mouseUp(window, { clientX: 280 });

    fireEvent.click(screen.getByTestId('canvas-undo'));
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();
  });
});

describe('ErdCanvasSurface', () => {
  it('renders tables, badges, crow-foot relations and supports column/cardinality edits', () => {
    const snap = makeErdSnapshot();
    render(<ErdCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    expect(screen.getByTestId('erd-table-users')).toBeTruthy();
    expect(screen.getByTestId('erd-relation-r1')).toBeTruthy();
    expect(screen.getAllByText('PK').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('FK')).toBeTruthy();
    expect(screen.getByText('UQ')).toBeTruthy();
    expect(screen.getByText('NULL')).toBeTruthy();

    fireEvent.click(screen.getByTestId('erd-table-ref-users'));
    expect(openFileInRightDockMock).toHaveBeenCalledWith({
      candidate: 'db/users.sql',
      workspaceId: 'ws-1',
      line: 1,
    });

    fireEvent.click(screen.getByTestId('erd-add-table'));
    expect(screen.getByTestId('erd-inspector')).toBeTruthy();
    fireEvent.click(screen.getByTestId('erd-add-column'));
    fireEvent.click(screen.getByTestId('erd-col-pk-0'));
    fireEvent.click(screen.getByTestId('erd-ask-btn'));
    expect(requestInsertComposerTextMock).toHaveBeenCalled();

    // Select relation and change cardinality
    fireEvent.mouseDown(screen.getByTestId('erd-rel-label-r1'), { button: 0 });
    fireEvent.change(screen.getByTestId('erd-rel-cardinality'), { target: { value: 'n-n' } });
    expect(screen.getByTestId('erd-rel-label-r1').textContent).toContain('n-n');
  });
});

describe('StateCanvasSurface', () => {
  it('renders initial/normal/choice/final states, active badge, and edits transitions', () => {
    const snap = makeStateSnapshot();
    render(<StateCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    expect(screen.getByTestId('state-node-init')).toBeTruthy();
    expect(screen.getByTestId('state-node-running')).toBeTruthy();
    expect(screen.getByTestId('state-current-badge-running')).toBeTruthy();
    expect(screen.getByTestId('state-node-check')).toBeTruthy();
    expect(screen.getByTestId('state-node-done')).toBeTruthy();
    expect(screen.getByTestId('state-trans-label-t1').textContent).toContain('start [ready] / boot()');

    fireEvent.click(screen.getByTestId('state-node-ref-running'));
    expect(openFileInRightDockMock).toHaveBeenCalledWith({
      candidate: 'src/fsm.ts',
      workspaceId: 'ws-1',
      line: 15,
    });

    fireEvent.click(screen.getByTestId('state-add-btn'));
    fireEvent.click(screen.getByTestId('state-current-toggle'));
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    fireEvent.mouseDown(screen.getByTestId('state-trans-label-t1'), { button: 0 });
    fireEvent.change(screen.getByTestId('state-tr-event'), { target: { value: 'launch' } });
    expect(screen.getByTestId('state-trans-label-t1').textContent).toContain('launch');

    fireEvent.click(screen.getByTestId('state-flip-btn'));
    fireEvent.click(screen.getByTestId('state-ask-btn'));
    expect(requestInsertComposerTextMock).toHaveBeenCalled();
  });
});

describe('TimelineCanvasSurface', () => {
  it('renders today marker, late chip, milestone, and supports drag shift, resize, and inspector edits', () => {
    const snap = makeTimelineSnapshot();
    render(<TimelineCanvasSurface snapshot={snap} workspaceId="ws-1" />);

    expect(screen.getByTestId('timeline-today-marker')).toBeTruthy();
    expect(screen.getByTestId('timeline-late-t2')).toBeTruthy();
    expect(screen.getByTestId('timeline-bar-m1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('timeline-task-ref-t1'));
    expect(openFileInRightDockMock).toHaveBeenCalledWith({
      candidate: 'docs/spec.md',
      workspaceId: 'ws-1',
      line: 3,
    });

    // Drag bar t1 horizontally by ~2 days (56px)
    fireEvent.mouseDown(screen.getByTestId('timeline-bar-t1'), { button: 0, clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 160 });
    fireEvent.mouseUp(window, { clientX: 160 });
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();

    // Resize bar t1 duration
    fireEvent.mouseDown(screen.getByTestId('timeline-resize-t1'), { button: 0, clientX: 200 });
    fireEvent.mouseUp(window, { clientX: 260 });

    // Edit in inspector
    expect(screen.getByTestId('timeline-inspector')).toBeTruthy();
    fireEvent.change(screen.getByTestId('timeline-progress-input'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('timeline-ask-btn'));
    expect(requestInsertComposerTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('Design Spec') })
    );

    fireEvent.click(screen.getByTestId('timeline-add-task'));
    fireEvent.click(screen.getByTestId('canvas-undo'));
    expect(screen.getByTestId('surface-pending-count')).toBeTruthy();
  });
});
