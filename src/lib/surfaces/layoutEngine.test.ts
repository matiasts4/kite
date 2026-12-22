import { describe, expect, it } from 'vitest';
import {
  DIAGRAM_SIZING,
  layoutDiagram,
  layoutErd,
  layoutSequence,
  layoutState,
  layoutTimeline,
  parseUtcDay,
  STATE_SIZING,
} from './layoutEngine';
import type { DiagramSpec, ErdSpec, SequenceSpec, StateSpec, TimelineSpec } from './types';

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe('layoutEngine', () => {
  describe('layoutDiagram', () => {
    it('places nodes deterministically in LR and TB directions with orthogonal rounded edges', () => {
      const baseSpec: DiagramSpec = {
        direction: 'LR',
        nodes: [
          { id: 'client', label: 'Web Client', kind: 'client' },
          { id: 'api', label: 'API Gateway', kind: 'service' },
          { id: 'db', label: 'Postgres', kind: 'database' },
        ],
        edges: [
          { id: 'e1', from: 'client', to: 'api', label: 'HTTPS', style: 'sync' },
          { id: 'e2', from: 'api', to: 'db', label: 'SQL', style: 'data' },
        ],
      };

      const lr = layoutDiagram(baseSpec);
      expect(lr.nodes.size).toBe(3);
      expect(lr.nodes.get('client')!.w).toBe(DIAGRAM_SIZING.nodeW);
      expect(lr.nodes.get('client')!.h).toBe(DIAGRAM_SIZING.nodeH);
      expect(lr.nodes.get('client')!.x).toBeLessThan(lr.nodes.get('api')!.x);
      expect(lr.nodes.get('api')!.x).toBeLessThan(lr.nodes.get('db')!.x);

      const e1 = lr.edges.get('e1')!;
      expect(e1.d).toMatch(/^M /);
      expect(e1.dir.x).toBeCloseTo(1, 2);
      expect(e1.dir.y).toBeCloseTo(0, 2);

      const tb = layoutDiagram({ ...baseSpec, direction: 'TB' });
      expect(tb.nodes.get('client')!.y).toBeLessThan(tb.nodes.get('api')!.y);
      expect(tb.nodes.get('api')!.y).toBeLessThan(tb.nodes.get('db')!.y);
      expect(tb.edges.get('e1')!.dir.y).toBeCloseTo(1, 2);
    });

    it('breaks cycles via DFS without infinite recursion and routes self-loops', () => {
      const spec: DiagramSpec = {
        direction: 'LR',
        nodes: [
          { id: 'a', label: 'Service A', kind: 'service' },
          { id: 'b', label: 'Service B', kind: 'service' },
          { id: 'c', label: 'Service C', kind: 'service' },
        ],
        edges: [
          { id: 'e1', from: 'a', to: 'b', style: 'sync' },
          { id: 'e2', from: 'b', to: 'c', style: 'sync' },
          { id: 'e3', from: 'c', to: 'a', label: 'retry', style: 'async' },
          { id: 'self', from: 'b', to: 'b', label: 'heartbeat', style: 'async' },
        ],
      };

      const layout = layoutDiagram(spec);
      expect(layout.nodes.size).toBe(3);
      expect(layout.edges.size).toBe(4);
      const selfLoop = layout.edges.get('self')!;
      expect(selfLoop.isSelfLoop).toBe(true);
      expect(selfLoop.d).toContain('Q ');
      expect(selfLoop.dir).toEqual({ x: 0, y: 1 });
    });

    it('partitions group bands so group containers never overlap and respects pinned coordinates', () => {
      const spec: DiagramSpec = {
        direction: 'LR',
        groups: [
          { id: 'g1', label: 'Edge Layer', color: 'blue' },
          { id: 'g2', label: 'Data Layer', color: 'green' },
        ],
        nodes: [
          { id: 'n1', label: 'CDN', kind: 'external', group: 'g1' },
          { id: 'n2', label: 'Proxy', kind: 'service', group: 'g1' },
          { id: 'n3', label: 'Primary DB', kind: 'database', group: 'g2' },
          { id: 'n4', label: 'Cache', kind: 'cache', group: 'g2' },
          { id: 'pinned', label: 'Pinned Note', kind: 'note', x: 920, y: 480 },
        ],
        edges: [
          { id: 'e1', from: 'n1', to: 'n2', style: 'sync' },
          { id: 'e2', from: 'n2', to: 'n3', style: 'data' },
          { id: 'e3', from: 'n2', to: 'n4', style: 'data' },
        ],
      };

      const layout = layoutDiagram(spec);
      const g1 = layout.groups.get('g1')!;
      const g2 = layout.groups.get('g2')!;
      expect(g1).toBeDefined();
      expect(g2).toBeDefined();
      expect(rectsOverlap(g1, g2)).toBe(false);

      const pinnedRect = layout.nodes.get('pinned')!;
      expect(pinnedRect.x).toBe(920);
      expect(pinnedRect.y).toBe(480);
    });
  });

  describe('layoutState', () => {
    it('uses STATE_SIZING for normal states and compact dimensions for initial/final nodes', () => {
      const spec: StateSpec = {
        direction: 'LR',
        states: [
          { id: 'start', label: 'Start', kind: 'initial' },
          { id: 'draft', label: 'Draft', kind: 'normal' },
          { id: 'done', label: 'Done', kind: 'final' },
        ],
        transitions: [
          { id: 't1', from: 'start', to: 'draft', event: 'create' },
          { id: 't2', from: 'draft', to: 'done', event: 'publish' },
        ],
        current: 'draft',
      };

      const layout = layoutState(spec);
      expect(layout.nodes.get('draft')!.w).toBe(STATE_SIZING.nodeW);
      expect(layout.nodes.get('draft')!.h).toBe(STATE_SIZING.nodeH);
      expect(layout.nodes.get('start')!.w).toBe(44);
      expect(layout.nodes.get('done')!.h).toBe(44);
      expect(layout.edges.size).toBe(2);
    });
  });

  describe('layoutErd', () => {
    it('computes dynamic table heights, exact column anchors, and crow-foot routes', () => {
      const spec: ErdSpec = {
        tables: [
          {
            id: 'users',
            label: 'users',
            columns: [
              { name: 'id', type: 'uuid', pk: true },
              { name: 'email', type: 'text', unique: true },
            ],
          },
          {
            id: 'orders',
            label: 'orders',
            columns: [
              { name: 'id', type: 'uuid', pk: true },
              { name: 'user_id', type: 'uuid', fk: 'users.id' },
              { name: 'total', type: 'int' },
              { name: 'created_at', type: 'timestamp' },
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

      const layout = layoutErd(spec);
      const usersRect = layout.tables.get('users')!;
      const ordersRect = layout.tables.get('orders')!;
      expect(ordersRect.h).toBeGreaterThan(usersRect.h);

      const userIdAnchor = layout.columnAnchors.get('orders')!.get('user_id')!;
      const route = layout.relations.get('r1')!;
      expect(route.cardinality).toBe('1-n');
      expect(route.end.y).toBe(userIdAnchor.y);
      expect(route.d).toMatch(/^M /);
    });
  });

  describe('layoutSequence', () => {
    it('computes lifelines, message rows, fragment bounds with dividers, and derived activations', () => {
      const spec: SequenceSpec = {
        participants: [
          { id: 'client', label: 'Client', kind: 'client' },
          { id: 'auth', label: 'Auth', kind: 'service' },
          { id: 'db', label: 'DB', kind: 'database' },
        ],
        messages: [
          { id: 'm1', from: 'client', to: 'auth', label: 'POST /login', kind: 'sync' },
          { id: 'm2', from: 'auth', to: 'db', label: 'SELECT user', kind: 'sync' },
          { id: 'm3', from: 'db', to: 'auth', label: 'user row', kind: 'return' },
          { id: 'm4', from: 'auth', to: 'client', label: '200 JWT', kind: 'return' },
        ],
        fragments: [
          {
            id: 'f1',
            kind: 'alt',
            label: 'valid credentials',
            fromIndex: 1,
            toIndex: 3,
            dividers: [{ label: 'invalid', beforeMessageIndex: 3 }],
          },
        ],
      };

      const layout = layoutSequence(spec);
      expect(layout.lifelines.get('client')!.x).toBeLessThan(layout.lifelines.get('auth')!.x);
      expect(layout.messages).toHaveLength(4);
      expect(layout.messages[0]!.y).toBeLessThan(layout.messages[3]!.y);
      expect(layout.fragments).toHaveLength(1);
      expect(layout.fragments[0]!.dividers).toHaveLength(1);
      expect(layout.activations.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('layoutTimeline', () => {
    it('parses UTC dates, identifies critical path tasks, and flags late dependencies', () => {
      const spec: TimelineSpec = {
        tasks: [
          { id: 't1', label: 'Design', start: '2026-01-01', end: '2026-01-05' },
          { id: 't2', label: 'Backend', start: '2026-01-06', end: '2026-01-15', dependsOn: ['t1'] },
          { id: 't3', label: 'Docs', start: '2026-01-06', end: '2026-01-08', dependsOn: ['t1'] },
          { id: 't4', label: 'QA', start: '2026-01-12', end: '2026-01-18', dependsOn: ['t2'] },
        ],
      };

      const layout = layoutTimeline(spec);
      expect(layout.minDay).toBe(parseUtcDay('2026-01-01'));
      expect(layout.maxDay).toBe(parseUtcDay('2026-01-18'));
      expect(layout.criticalIds.has('t1')).toBe(true);
      expect(layout.criticalIds.has('t2')).toBe(true);
      expect(layout.criticalIds.has('t4')).toBe(true);
      expect(layout.criticalIds.has('t3')).toBe(false);

      // t4 starts Jan 12 before t2 ends Jan 15 -> late!
      expect(layout.lateTasks.get('t4')).toBe('t2');
      expect(layout.tasks.get('t4')!.lateReason).toBe('t2');
      expect(layout.dayToX(layout.maxDay)).toBeGreaterThan(layout.dayToX(layout.minDay));
    });
  });
});
