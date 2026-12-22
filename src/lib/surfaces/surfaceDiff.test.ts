import { describe, expect, it } from 'vitest';
import {
  computeSurfaceDiff,
  diffChecklist,
  diffDiagram,
  diffErd,
  diffKanban,
  diffReview,
  diffSequence,
  diffState,
  diffTable,
  diffTimeline,
  HistoryStack,
} from './surfaceDiff';
import type {
  ChecklistSpec,
  DiagramSpec,
  ErdSpec,
  KanbanSpec,
  ReviewSpec,
  SequenceSpec,
  StateSpec,
  TableSpec,
  TimelineSpec,
} from './types';

describe('surfaceDiff', () => {
  describe('HistoryStack', () => {
    it('supports immutable push, undo, redo, and enforces max depth 100', () => {
      let stack = HistoryStack.create(0);
      expect(stack.canUndo()).toBe(false);
      expect(stack.canRedo()).toBe(false);

      stack = stack.push(1).push(2).push(3);
      expect(stack.present).toBe(3);
      expect(stack.canUndo()).toBe(true);

      stack = stack.undo();
      expect(stack.present).toBe(2);
      expect(stack.canRedo()).toBe(true);

      stack = stack.redo();
      expect(stack.present).toBe(3);
      expect(stack.canRedo()).toBe(false);

      // Push clears future
      stack = stack.undo().push(99);
      expect(stack.present).toBe(99);
      expect(stack.canRedo()).toBe(false);

      // Depth cap 100
      let deep = HistoryStack.create(0);
      for (let i = 1; i <= 125; i++) {
        deep = deep.push(i);
      }
      expect(deep.past.length).toBe(100);
      expect(deep.present).toBe(125);
    });
  });

  it('diffs DiagramSpec moves, node/edge/group edits, and direction flips', () => {
    const base: DiagramSpec = {
      direction: 'LR',
      groups: [{ id: 'g1', label: 'Core' }],
      nodes: [
        { id: 'a', label: 'API', kind: 'service', x: 100, y: 100, group: 'g1' },
        { id: 'b', label: 'DB', kind: 'database' },
      ],
      edges: [{ id: 'e1', from: 'a', to: 'b', style: 'data' }],
    };
    const working: DiagramSpec = {
      direction: 'TB',
      groups: [{ id: 'g1', label: 'Platform' }],
      nodes: [
        { id: 'a', label: 'Gateway', kind: 'service', x: 240, y: 100, group: 'g1', status: 'planned' },
        { id: 'c', label: 'Cache', kind: 'cache' },
      ],
      edges: [{ id: 'e2', from: 'a', to: 'c', label: 'GET', style: 'sync' }],
    };

    const res = diffDiagram(base, working);
    const ops = res.changes.map((c) => c.op);
    expect(ops).toContain('set_direction');
    expect(ops).toContain('update_group');
    expect(ops).toContain('move_node');
    expect(ops).toContain('update_node');
    expect(ops).toContain('add_node');
    expect(ops).toContain('remove_node');
    expect(ops).toContain('add_edge');
    expect(ops).toContain('remove_edge');
    expect(res.summary.length).toBeGreaterThan(0);
  });

  it('diffs Sequence, ERD, State, Timeline, Table, and Checklist specs', () => {
    const seqBase: SequenceSpec = {
      participants: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
      ],
      messages: [{ id: 'm1', from: 'a', to: 'b', label: 'ping', kind: 'sync' }],
    };
    const seqWork: SequenceSpec = {
      participants: [
        { id: 'b', label: 'B' },
        { id: 'a', label: 'A' },
      ],
      messages: [{ id: 'm1', from: 'a', to: 'b', label: 'ping!', kind: 'async' }],
    };
    expect(diffSequence(seqBase, seqWork).changes.map((c) => c.op)).toEqual([
      'reorder_participants',
      'update_message',
    ]);

    const erdBase: ErdSpec = {
      tables: [{ id: 't1', label: 'users', columns: [{ name: 'id', pk: true }] }],
      relations: [],
    };
    const erdWork: ErdSpec = {
      tables: [
        {
          id: 't1',
          label: 'users',
          columns: [
            { name: 'id', pk: true },
            { name: 'email', unique: true },
          ],
        },
      ],
      relations: [],
    };
    expect(diffErd(erdBase, erdWork).changes.map((c) => c.op)).toContain('update_table');

    const stateBase: StateSpec = {
      direction: 'LR',
      states: [{ id: 's1', label: 'Idle', kind: 'normal' }],
      transitions: [],
      current: 's1',
    };
    const stateWork: StateSpec = {
      direction: 'LR',
      states: [
        { id: 's1', label: 'Idle', kind: 'normal' },
        { id: 's2', label: 'Active', kind: 'normal' },
      ],
      transitions: [{ id: 'tr1', from: 's1', to: 's2', event: 'start' }],
      current: 's2',
    };
    expect(diffState(stateBase, stateWork).changes.map((c) => c.op)).toEqual([
      'set_current',
      'add_state',
      'add_transition',
    ]);

    const tlBase: TimelineSpec = {
      tasks: [{ id: 'k1', label: 'Build', start: '2026-02-01', end: '2026-02-05', progress: 20 }],
    };
    const tlWork: TimelineSpec = {
      tasks: [{ id: 'k1', label: 'Build', start: '2026-02-02', end: '2026-02-07', progress: 60 }],
    };
    expect(diffTimeline(tlBase, tlWork).changes.map((c) => c.op)).toEqual([
      'reschedule_task',
      'set_progress',
    ]);

    const tblBase: TableSpec = {
      columns: [{ key: 'name', label: 'Name', editable: true }],
      rows: [{ id: 'r1', cells: { name: 'Alpha' } }],
    };
    const tblWork: TableSpec = {
      columns: [{ key: 'name', label: 'Name', editable: true }],
      rows: [{ id: 'r1', cells: { name: 'Beta' } }],
    };
    expect(diffTable(tblBase, tblWork).changes).toEqual([
      { op: 'edit_cell', row: 'r1', column: 'name', from: 'Alpha', to: 'Beta' },
    ]);

    const chkBase: ChecklistSpec = {
      run: 'idle',
      items: [{ id: 'i1', label: 'Step 1', done: false, items: [{ id: 's1', label: 'Sub', done: false }] }],
    };
    const chkWork: ChecklistSpec = {
      run: 'step',
      items: [{ id: 'i1', label: 'Step 1', done: true, items: [{ id: 's1', label: 'Sub', done: true }] }],
    };
    expect(diffChecklist(chkBase, chkWork).changes.map((c) => c.op)).toEqual([
      'set_run_mode',
      'toggle_item',
      'update_subitem',
    ]);
  });

  it('emits dispatch op when a kanban card is dropped into a starts: true column', () => {
    const base: KanbanSpec = {
      columns: [
        { id: 'todo', label: 'To Do' },
        { id: 'doing', label: 'In Progress', starts: true },
      ],
      cards: [{ id: 'c1', column: 'todo', title: 'Implement auth' }],
    };
    const working: KanbanSpec = {
      columns: base.columns,
      cards: [{ id: 'c1', column: 'doing', title: 'Implement auth' }],
    };

    const res = diffKanban(base, working);
    expect(res.changes).toContainEqual({ op: 'move_card', id: 'c1', from: 'todo', to: 'doing' });
    expect(res.changes).toContainEqual({ op: 'dispatch', card: 'c1', column: 'doing' });
  });

  it('emits decide ops for newly changed review hunk decisions and comments via computeSurfaceDiff', () => {
    const base: ReviewSpec = {
      files: [
        {
          path: 'src/app.ts',
          hunks: [
            {
              id: 'h1',
              header: '@@ -1,2 +1,2 @@',
              oldStart: 1,
              oldLines: 2,
              newStart: 1,
              newLines: 2,
              lines: [{ type: 'add', content: 'const x = 1;' }],
            },
          ],
        },
      ],
    };
    const working: ReviewSpec = {
      files: [
        {
          path: 'src/app.ts',
          hunks: [
            {
              ...base.files[0]!.hunks[0]!,
              decision: 'reject',
              comment: 'Use let instead',
            },
          ],
        },
      ],
    };

    const diff = diffReview(base, working);
    expect(diff.changes).toEqual([
      {
        op: 'decide',
        hunk: 'h1',
        file: 'src/app.ts',
        decision: 'reject',
        comment: 'Use let instead',
      },
    ]);

    const unified = computeSurfaceDiff('review', base, working);
    expect(unified.count).toBe(1);
    expect(unified.summary[0]).toContain('Rejected src/app.ts (h1)');
  });
});
