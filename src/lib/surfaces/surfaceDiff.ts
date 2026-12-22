/**
 * Semantic diff engine and immutable 100-step Undo/Redo `HistoryStack<T>`
 * for all editable Kite Inline Interactive Surfaces.
 */

import type {
  ChecklistSpec,
  DiagramSpec,
  ErdSpec,
  KanbanSpec,
  ReviewSpec,
  SequenceSpec,
  StateSpec,
  SurfaceKind,
  SurfaceSpec,
  TableSpec,
  TimelineSpec,
} from './types';

export interface SurfaceChange {
  op: string;
  [key: string]: unknown;
}

export interface SurfaceDiff {
  changes: SurfaceChange[];
  summary: string[];
}

export interface SurfaceDiffResult extends SurfaceDiff {
  count: number;
}

// ---------------------------------------------------------------------------
// Immutable HistoryStack<T> (max depth 100)
// ---------------------------------------------------------------------------

export const DEFAULT_HISTORY_MAX_DEPTH = 100;

export class HistoryStack<T> {
  readonly past: readonly T[];
  readonly present: T;
  readonly future: readonly T[];
  readonly maxDepth: number;

  constructor(
    present: T,
    past: readonly T[] = [],
    future: readonly T[] = [],
    maxDepth: number = DEFAULT_HISTORY_MAX_DEPTH
  ) {
    this.present = present;
    this.past = past;
    this.future = future;
    this.maxDepth = Math.max(1, Math.floor(maxDepth));
  }

  static create<T>(initial: T, maxDepth: number = DEFAULT_HISTORY_MAX_DEPTH): HistoryStack<T> {
    return new HistoryStack<T>(initial, [], [], maxDepth);
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  push(next: T): HistoryStack<T> {
    const nextPast = [...this.past, this.present];
    const trimmed =
      nextPast.length > this.maxDepth
        ? nextPast.slice(nextPast.length - this.maxDepth)
        : nextPast;
    return new HistoryStack<T>(next, trimmed, [], this.maxDepth);
  }

  undo(): HistoryStack<T> {
    if (this.past.length === 0) return this;
    const prev = this.past[this.past.length - 1]!;
    const nextPast = this.past.slice(0, -1);
    const nextFuture = [this.present, ...this.future];
    return new HistoryStack<T>(prev, nextPast, nextFuture, this.maxDepth);
  }

  redo(): HistoryStack<T> {
    if (this.future.length === 0) return this;
    const next = this.future[0]!;
    const nextFuture = this.future.slice(1);
    const nextPast = [...this.past, this.present];
    const trimmed =
      nextPast.length > this.maxDepth
        ? nextPast.slice(nextPast.length - this.maxDepth)
        : nextPast;
    return new HistoryStack<T>(next, trimmed, nextFuture, this.maxDepth);
  }

  reset(next: T): HistoryStack<T> {
    return new HistoryStack<T>(next, [], [], this.maxDepth);
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function stableEq(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function movedCoord(a?: number, b?: number): boolean {
  const fa = typeof a === 'number' && Number.isFinite(a);
  const fb = typeof b === 'number' && Number.isFinite(b);
  if (!fa && !fb) return false;
  if (fa !== fb) return true;
  return Math.abs(a! - b!) >= 1;
}

// ---------------------------------------------------------------------------
// 1. Diagram diff
// ---------------------------------------------------------------------------

export function diffDiagram(base: DiagramSpec, working: DiagramSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  if (base.direction !== working.direction) {
    changes.push({ op: 'set_direction', from: base.direction, to: working.direction });
    summary.push(`Flipped direction to ${working.direction}`);
  }

  const baseGroups = new Map((base.groups ?? []).map((g) => [g.id, g]));
  const workGroups = new Map((working.groups ?? []).map((g) => [g.id, g]));

  for (const [id, g] of workGroups) {
    const prev = baseGroups.get(id);
    if (!prev) {
      changes.push({ op: 'add_group', id, label: g.label, color: g.color });
      summary.push(`Added group "${g.label}"`);
    } else if (prev.label !== g.label || prev.color !== g.color) {
      changes.push({
        op: 'update_group',
        id,
        ...(prev.label !== g.label ? { label: g.label } : {}),
        ...(prev.color !== g.color ? { color: g.color } : {}),
      });
      summary.push(`Renamed group "${prev.label}" to "${g.label}"`);
    }
  }
  for (const [id, g] of baseGroups) {
    if (!workGroups.has(id)) {
      changes.push({ op: 'remove_group', id });
      summary.push(`Removed group "${g.label}"`);
    }
  }

  const baseNodes = new Map(base.nodes.map((n) => [n.id, n]));
  const workNodes = new Map(working.nodes.map((n) => [n.id, n]));

  for (const [id, n] of workNodes) {
    const prev = baseNodes.get(id);
    if (!prev) {
      changes.push({ op: 'add_node', id, label: n.label, kind: n.kind, group: n.group });
      summary.push(`Added node "${n.label}"`);
      continue;
    }

    if (movedCoord(prev.x, n.x) || movedCoord(prev.y, n.y)) {
      changes.push({ op: 'move_node', id, x: n.x, y: n.y });
      summary.push(`Moved "${n.label}"`);
    }

    const updatedFields: Record<string, unknown> = {};
    const keys: Array<keyof typeof n> = [
      'label',
      'kind',
      'status',
      'group',
      'tech',
      'description',
      'color',
    ];
    for (const k of keys) {
      if (!stableEq(prev[k], n[k])) {
        updatedFields[k] = n[k];
      }
    }
    if (Object.keys(updatedFields).length > 0) {
      changes.push({ op: 'update_node', id, fields: updatedFields });
      if (updatedFields.label) {
        summary.push(`Renamed "${prev.label}" to "${n.label}"`);
      } else {
        summary.push(`Updated "${n.label}" (${Object.keys(updatedFields).join(', ')})`);
      }
    }
  }

  for (const [id, n] of baseNodes) {
    if (!workNodes.has(id)) {
      changes.push({ op: 'remove_node', id });
      summary.push(`Removed node "${n.label}"`);
    }
  }

  const baseEdges = new Map(base.edges.map((e) => [e.id, e]));
  const workEdges = new Map(working.edges.map((e) => [e.id, e]));

  for (const [id, e] of workEdges) {
    const prev = baseEdges.get(id);
    if (!prev) {
      changes.push({ op: 'add_edge', id, from: e.from, to: e.to, label: e.label, style: e.style });
      summary.push(`Connected ${e.from} -> ${e.to}${e.label ? ` (${e.label})` : ''}`);
    } else if (
      prev.from !== e.from ||
      prev.to !== e.to ||
      prev.label !== e.label ||
      prev.style !== e.style ||
      prev.color !== e.color
    ) {
      changes.push({ op: 'update_edge', id, from: e.from, to: e.to, label: e.label, style: e.style });
      summary.push(`Updated edge ${e.from} -> ${e.to}`);
    }
  }
  for (const [id, e] of baseEdges) {
    if (!workEdges.has(id)) {
      changes.push({ op: 'remove_edge', id });
      summary.push(`Removed edge ${e.from} -> ${e.to}`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 2. Sequence diff
// ---------------------------------------------------------------------------

export function diffSequence(base: SequenceSpec, working: SequenceSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const baseParts = new Map(base.participants.map((p) => [p.id, p]));
  const workParts = new Map(working.participants.map((p) => [p.id, p]));

  for (const [id, p] of workParts) {
    const prev = baseParts.get(id);
    if (!prev) {
      changes.push({ op: 'add_participant', id, label: p.label });
      summary.push(`Added participant "${p.label}"`);
    } else if (prev.label !== p.label || prev.kind !== p.kind || prev.color !== p.color) {
      changes.push({ op: 'update_participant', id, label: p.label, kind: p.kind });
      summary.push(`Updated participant "${p.label}"`);
    }
  }
  for (const [id, p] of baseParts) {
    if (!workParts.has(id)) {
      changes.push({ op: 'remove_participant', id });
      summary.push(`Removed participant "${p.label}"`);
    }
  }

  const baseOrder = base.participants.map((p) => p.id).filter((id) => workParts.has(id));
  const workOrder = working.participants.map((p) => p.id).filter((id) => baseParts.has(id));
  if (baseOrder.join('\0') !== workOrder.join('\0')) {
    changes.push({ op: 'reorder_participants', order: working.participants.map((p) => p.id) });
    summary.push('Reordered participants');
  }

  const baseMsgs = new Map(base.messages.map((m) => [m.id, m]));
  const workMsgs = new Map(working.messages.map((m) => [m.id, m]));

  for (const [id, m] of workMsgs) {
    const prev = baseMsgs.get(id);
    if (!prev) {
      changes.push({ op: 'add_message', id, from: m.from, to: m.to, label: m.label, kind: m.kind });
      summary.push(`Added message ${m.from} -> ${m.to}: "${m.label}"`);
    } else if (
      prev.from !== m.from ||
      prev.to !== m.to ||
      prev.label !== m.label ||
      prev.kind !== m.kind ||
      prev.note !== m.note
    ) {
      changes.push({ op: 'update_message', id, from: m.from, to: m.to, label: m.label, kind: m.kind });
      summary.push(`Updated message "${m.label}"`);
    }
  }
  for (const [id, m] of baseMsgs) {
    if (!workMsgs.has(id)) {
      changes.push({ op: 'remove_message', id });
      summary.push(`Removed message "${m.label}"`);
    }
  }

  const baseMsgOrder = base.messages.map((m) => m.id).filter((id) => workMsgs.has(id));
  const workMsgOrder = working.messages.map((m) => m.id).filter((id) => baseMsgs.has(id));
  if (baseMsgOrder.join('\0') !== workMsgOrder.join('\0')) {
    changes.push({ op: 'reorder_messages', order: working.messages.map((m) => m.id) });
    summary.push('Reordered messages');
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 3. ERD diff
// ---------------------------------------------------------------------------

export function diffErd(base: ErdSpec, working: ErdSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const baseTables = new Map(base.tables.map((t) => [t.id, t]));
  const workTables = new Map(working.tables.map((t) => [t.id, t]));

  for (const [id, t] of workTables) {
    const prev = baseTables.get(id);
    if (!prev) {
      changes.push({ op: 'add_table', id, label: t.label });
      summary.push(`Added table "${t.label}"`);
      continue;
    }
    if (movedCoord(prev.x, t.x) || movedCoord(prev.y, t.y)) {
      changes.push({ op: 'move_table', id, x: t.x, y: t.y });
      summary.push(`Moved table "${t.label}"`);
    }
    if (prev.label !== t.label || prev.color !== t.color || !stableEq(prev.columns, t.columns)) {
      changes.push({ op: 'update_table', id, label: t.label, columns: t.columns });
      summary.push(`Updated table "${t.label}"`);
    }
  }
  for (const [id, t] of baseTables) {
    if (!workTables.has(id)) {
      changes.push({ op: 'remove_table', id });
      summary.push(`Removed table "${t.label}"`);
    }
  }

  const baseRels = new Map(base.relations.map((r) => [r.id, r]));
  const workRels = new Map(working.relations.map((r) => [r.id, r]));

  for (const [id, r] of workRels) {
    const prev = baseRels.get(id);
    if (!prev) {
      changes.push({
        op: 'add_relation',
        id,
        from: r.from,
        to: r.to,
        cardinality: r.cardinality,
        label: r.label,
      });
      summary.push(`Added relation ${r.from} (${r.cardinality}) ${r.to}`);
    } else if (!stableEq(prev, r)) {
      changes.push({
        op: 'update_relation',
        id,
        from: r.from,
        to: r.to,
        cardinality: r.cardinality,
        label: r.label,
      });
      summary.push(`Updated relation ${r.from} -> ${r.to}`);
    }
  }
  for (const [id, r] of baseRels) {
    if (!workRels.has(id)) {
      changes.push({ op: 'remove_relation', id });
      summary.push(`Removed relation ${r.from} -> ${r.to}`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 4. State diff
// ---------------------------------------------------------------------------

export function diffState(base: StateSpec, working: StateSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  if (base.direction !== working.direction) {
    changes.push({ op: 'set_direction', from: base.direction, to: working.direction });
    summary.push(`Flipped direction to ${working.direction}`);
  }
  if (base.current !== working.current) {
    changes.push({ op: 'set_current', from: base.current, to: working.current });
    summary.push(`Set active state to "${working.current ?? 'none'}"`);
  }

  const baseStates = new Map(base.states.map((s) => [s.id, s]));
  const workStates = new Map(working.states.map((s) => [s.id, s]));

  for (const [id, s] of workStates) {
    const prev = baseStates.get(id);
    if (!prev) {
      changes.push({ op: 'add_state', id, label: s.label, kind: s.kind });
      summary.push(`Added state "${s.label}"`);
      continue;
    }
    if (movedCoord(prev.x, s.x) || movedCoord(prev.y, s.y)) {
      changes.push({ op: 'move_state', id, x: s.x, y: s.y });
      summary.push(`Moved state "${s.label}"`);
    }
    if (
      prev.label !== s.label ||
      prev.kind !== s.kind ||
      prev.description !== s.description ||
      prev.group !== s.group ||
      prev.color !== s.color
    ) {
      changes.push({ op: 'update_state', id, label: s.label, kind: s.kind });
      summary.push(`Updated state "${s.label}"`);
    }
  }
  for (const [id, s] of baseStates) {
    if (!workStates.has(id)) {
      changes.push({ op: 'remove_state', id });
      summary.push(`Removed state "${s.label}"`);
    }
  }

  const baseTrans = new Map(base.transitions.map((t) => [t.id, t]));
  const workTrans = new Map(working.transitions.map((t) => [t.id, t]));

  for (const [id, t] of workTrans) {
    const prev = baseTrans.get(id);
    if (!prev) {
      changes.push({ op: 'add_transition', id, from: t.from, to: t.to, event: t.event });
      summary.push(`Added transition ${t.from} -> ${t.to}`);
    } else if (!stableEq(prev, t)) {
      changes.push({ op: 'update_transition', id, from: t.from, to: t.to, event: t.event });
      summary.push(`Updated transition ${t.from} -> ${t.to}`);
    }
  }
  for (const [id, t] of baseTrans) {
    if (!workTrans.has(id)) {
      changes.push({ op: 'remove_transition', id });
      summary.push(`Removed transition ${t.from} -> ${t.to}`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 5. Timeline diff
// ---------------------------------------------------------------------------

export function diffTimeline(base: TimelineSpec, working: TimelineSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const baseTasks = new Map(base.tasks.map((t) => [t.id, t]));
  const workTasks = new Map(working.tasks.map((t) => [t.id, t]));

  for (const [id, t] of workTasks) {
    const prev = baseTasks.get(id);
    if (!prev) {
      changes.push({ op: 'add_task', id, label: t.label, start: t.start, end: t.end });
      summary.push(`Added task "${t.label}" (${t.start}..${t.end})`);
      continue;
    }
    if (prev.start !== t.start || prev.end !== t.end) {
      changes.push({ op: 'reschedule_task', id, start: t.start, end: t.end });
      summary.push(`Rescheduled "${t.label}" to ${t.start}..${t.end}`);
    }
    if (prev.progress !== t.progress) {
      changes.push({ op: 'set_progress', id, progress: t.progress });
      summary.push(`Set "${t.label}" progress to ${t.progress ?? 0}%`);
    }
    if (
      prev.label !== t.label ||
      prev.group !== t.group ||
      prev.milestone !== t.milestone ||
      !stableEq(prev.dependsOn ?? [], t.dependsOn ?? [])
    ) {
      changes.push({ op: 'update_task', id, label: t.label });
      summary.push(`Updated task "${t.label}"`);
    }
  }
  for (const [id, t] of baseTasks) {
    if (!workTasks.has(id)) {
      changes.push({ op: 'remove_task', id });
      summary.push(`Removed task "${t.label}"`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 6. Table diff
// ---------------------------------------------------------------------------

export function diffTable(base: TableSpec, working: TableSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const baseRows = new Map(base.rows.map((r) => [r.id, r]));
  const workRows = new Map(working.rows.map((r) => [r.id, r]));

  for (const [id, row] of workRows) {
    const prev = baseRows.get(id);
    if (!prev) {
      changes.push({ op: 'add_row', id, cells: row.cells });
      summary.push(`Added row "${id}"`);
      continue;
    }
    for (const col of working.columns) {
      const prevVal = prev.cells[col.key];
      const nextVal = row.cells[col.key];
      if (!stableEq(prevVal, nextVal)) {
        changes.push({ op: 'edit_cell', row: id, column: col.key, from: prevVal, to: nextVal });
        summary.push(`Edited ${col.label} in row "${id}"`);
      }
    }
  }
  for (const [id] of baseRows) {
    if (!workRows.has(id)) {
      changes.push({ op: 'remove_row', id });
      summary.push(`Removed row "${id}"`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 7. Checklist diff
// ---------------------------------------------------------------------------

export function diffChecklist(base: ChecklistSpec, working: ChecklistSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  if (base.run !== working.run) {
    changes.push({ op: 'set_run_mode', from: base.run ?? 'idle', to: working.run ?? 'idle' });
    summary.push(`Changed run mode to ${working.run ?? 'idle'}`);
  }

  const baseItems = new Map(base.items.map((it) => [it.id, it]));
  const workItems = new Map(working.items.map((it) => [it.id, it]));

  for (const [id, it] of workItems) {
    const prev = baseItems.get(id);
    if (!prev) {
      changes.push({ op: 'add_item', id, label: it.label });
      summary.push(`Added item "${it.label}"`);
      continue;
    }
    if (Boolean(prev.done) !== Boolean(it.done)) {
      changes.push({ op: 'toggle_item', id, done: Boolean(it.done) });
      summary.push(`${it.done ? 'Checked' : 'Unchecked'} "${it.label}"`);
    }
    if (Boolean(prev.skipped) !== Boolean(it.skipped) || prev.status !== it.status) {
      changes.push({ op: 'update_status', id, status: it.status, skipped: Boolean(it.skipped) });
      summary.push(`Updated status of "${it.label}"`);
    }
    if (prev.label !== it.label) {
      changes.push({ op: 'rename_item', id, from: prev.label, to: it.label });
      summary.push(`Renamed "${prev.label}" to "${it.label}"`);
    }

    const prevSubs = new Map((prev.items ?? []).map((s) => [s.id, s]));
    const workSubs = new Map((it.items ?? []).map((s) => [s.id, s]));
    for (const [subId, sub] of workSubs) {
      const prevSub = prevSubs.get(subId);
      if (!prevSub) {
        changes.push({ op: 'add_subitem', parent: id, id: subId, label: sub.label });
        summary.push(`Added sub-item "${sub.label}"`);
      } else if (Boolean(prevSub.done) !== Boolean(sub.done) || prevSub.label !== sub.label) {
        changes.push({ op: 'update_subitem', parent: id, id: subId, done: Boolean(sub.done), label: sub.label });
        summary.push(`Updated sub-item "${sub.label}"`);
      }
    }
    for (const [subId, sub] of prevSubs) {
      if (!workSubs.has(subId)) {
        changes.push({ op: 'remove_subitem', parent: id, id: subId });
        summary.push(`Removed sub-item "${sub.label}"`);
      }
    }
  }
  for (const [id, it] of baseItems) {
    if (!workItems.has(id)) {
      changes.push({ op: 'remove_item', id });
      summary.push(`Removed item "${it.label}"`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 8. Kanban diff (with `starts: true` dispatch detection)
// ---------------------------------------------------------------------------

export function diffKanban(base: KanbanSpec, working: KanbanSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const colById = new Map(working.columns.map((c) => [c.id, c]));
  const baseCards = new Map(base.cards.map((c) => [c.id, c]));
  const workCards = new Map(working.cards.map((c) => [c.id, c]));

  for (const [id, card] of workCards) {
    const prev = baseCards.get(id);
    if (!prev) {
      changes.push({ op: 'add_card', id, column: card.column, title: card.title });
      summary.push(`Added card "${card.title}"`);
      const targetCol = colById.get(card.column);
      if (targetCol?.starts) {
        changes.push({ op: 'dispatch', card: id, column: card.column });
        summary.push(`Dispatched "${card.title}" in "${targetCol.label}"`);
      }
      continue;
    }

    if (prev.column !== card.column) {
      changes.push({ op: 'move_card', id, from: prev.column, to: card.column });
      const targetCol = colById.get(card.column);
      summary.push(`Moved "${card.title}" to "${targetCol?.label ?? card.column}"`);
      if (targetCol?.starts) {
        changes.push({ op: 'dispatch', card: id, column: card.column });
        summary.push(`Dispatched "${card.title}"`);
      }
    }

    if (
      prev.title !== card.title ||
      prev.description !== card.description ||
      prev.assignee !== card.assignee ||
      prev.color !== card.color ||
      !stableEq(prev.tags ?? [], card.tags ?? [])
    ) {
      changes.push({ op: 'update_card', id, title: card.title });
      summary.push(`Updated card "${card.title}"`);
    }
  }
  for (const [id, card] of baseCards) {
    if (!workCards.has(id)) {
      changes.push({ op: 'remove_card', id });
      summary.push(`Removed card "${card.title}"`);
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// 9. Review diff (hunk decisions & comments)
// ---------------------------------------------------------------------------

export function diffReview(base: ReviewSpec, working: ReviewSpec): SurfaceDiff {
  const changes: SurfaceChange[] = [];
  const summary: string[] = [];

  const baseHunks = new Map<string, { decision?: string; comment?: string }>();
  for (const f of base.files) {
    for (const h of f.hunks) {
      baseHunks.set(`${f.path}::${h.id}`, { decision: h.decision, comment: h.comment });
    }
  }

  for (const f of working.files) {
    for (const h of f.hunks) {
      const prev = baseHunks.get(`${f.path}::${h.id}`);
      const prevDec = prev?.decision;
      const prevCom = prev?.comment ?? '';
      const nextCom = h.comment ?? '';
      if (prevDec !== h.decision || prevCom !== nextCom) {
        changes.push({
          op: 'decide',
          hunk: h.id,
          file: f.path,
          decision: h.decision ?? 'comment',
          ...(nextCom ? { comment: nextCom } : {}),
        });
        const verb =
          h.decision === 'accept'
            ? 'Accepted'
            : h.decision === 'reject'
              ? 'Rejected'
              : 'Commented on';
        summary.push(`${verb} ${f.path} (${h.id})`);
      }
    }
  }

  return { changes, summary };
}

// ---------------------------------------------------------------------------
// Unified dispatcher
// ---------------------------------------------------------------------------

export function computeSurfaceDiff(
  kind: SurfaceKind,
  base: SurfaceSpec,
  working: SurfaceSpec
): SurfaceDiffResult {
  let diff: SurfaceDiff;
  switch (kind) {
    case 'diagram':
      diff = diffDiagram(base as DiagramSpec, working as DiagramSpec);
      break;
    case 'sequence':
      diff = diffSequence(base as SequenceSpec, working as SequenceSpec);
      break;
    case 'erd':
      diff = diffErd(base as ErdSpec, working as ErdSpec);
      break;
    case 'state':
      diff = diffState(base as StateSpec, working as StateSpec);
      break;
    case 'timeline':
      diff = diffTimeline(base as TimelineSpec, working as TimelineSpec);
      break;
    case 'table':
      diff = diffTable(base as TableSpec, working as TableSpec);
      break;
    case 'checklist':
      diff = diffChecklist(base as ChecklistSpec, working as ChecklistSpec);
      break;
    case 'kanban':
      diff = diffKanban(base as KanbanSpec, working as KanbanSpec);
      break;
    case 'review':
      diff = diffReview(base as ReviewSpec, working as ReviewSpec);
      break;
    default:
      diff = { changes: [], summary: [] };
      break;
  }
  return {
    changes: diff.changes,
    summary: diff.summary,
    count: diff.changes.length,
  };
}
