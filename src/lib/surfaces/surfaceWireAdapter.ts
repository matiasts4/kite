/**
 * Bidirectional adapter between Kite Rust `kite-show` wire payloads and
 * TypeScript `src/lib/surfaces/types.ts` specs across all 12 surface kinds.
 */

import {
  normalizeSurfaceColor,
  type ChartPoint,
  type ChartSeries,
  type ChartSpec,
  type ChartType,
  type ChecklistItem,
  type ChecklistItemStatus,
  type ChecklistRunMode,
  type ChecklistSpec,
  type CodeRef,
  type DiagramDirection,
  type DiagramEdge,
  type DiagramEdgeStyle,
  type DiagramGroup,
  type DiagramNode,
  type DiagramNodeKind,
  type DiagramNodeStatus,
  type DiagramSpec,
  type ErdCardinality,
  type ErdColumn,
  type ErdRelation,
  type ErdSpec,
  type ErdTable,
  type FormField,
  type FormFieldOption,
  type FormFieldType,
  type FormSpec,
  type HtmlCspPolicy,
  type HtmlSpec,
  type KanbanCard,
  type KanbanColumn,
  type KanbanSpec,
  type ReviewDiffLine,
  type ReviewFile,
  type ReviewHunk,
  type ReviewHunkDecision,
  type ReviewSpec,
  type SequenceActivation,
  type SequenceFragment,
  type SequenceFragmentDivider,
  type SequenceFragmentKind,
  type SequenceMessage,
  type SequenceMessageKind,
  type SequenceParticipant,
  type SequenceParticipantKind,
  type SequenceSpec,
  type StateGroup,
  type StateNode,
  type StateNodeKind,
  type StateSpec,
  type StateTransition,
  type SurfaceKind,
  type SurfaceSpecByKind,
  type TableCellValue,
  type TableColumn,
  type TableColumnType,
  type TableRow,
  type TableSpec,
  type TimelineSpec,
  type TimelineTask,
} from './types';

function asObj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function parseCodeRef(raw: unknown): CodeRef | undefined {
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    const m = /^(.+?):([1-9]\d*)(?:-(\d+))?$/.exec(trimmed);
    if (m) {
      return {
        path: m[1],
        line: Number(m[2]),
        ...(m[3] ? { endLine: Number(m[3]) } : {}),
      };
    }
    return { path: trimmed };
  }
  const o = asObj(raw);
  if (!o) return undefined;
  const path = str(o.path);
  if (!path) return undefined;
  const line = num(o.line);
  const endLine = num(o.endLine ?? o.end_line);
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

function normalizeDiagram(raw: Record<string, unknown>): DiagramSpec {
  const direction: DiagramDirection =
    typeof raw.direction === 'string' && raw.direction.toUpperCase() === 'TB' ? 'TB' : 'LR';
  const groups: DiagramGroup[] = Array.isArray(raw.groups)
    ? raw.groups
        .map((g): DiagramGroup | null => {
          const o = asObj(g);
          const id = str(o?.id);
          if (!o || !id) return null;
          const color = normalizeSurfaceColor(str(o.color));
          return { id, label: str(o.label) ?? id, ...(color ? { color } : {}) };
        })
        .filter((g): g is DiagramGroup => g !== null)
    : [];
  const nodes: DiagramNode[] = Array.isArray(raw.nodes)
    ? raw.nodes
        .map((n): DiagramNode | null => {
          const o = asObj(n);
          const id = str(o?.id);
          if (!o || !id) return null;
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          return {
            id,
            label: str(o.label) ?? id,
            kind: (str(o.kind) as DiagramNodeKind) ?? 'service',
            ...(str(o.status) ? { status: str(o.status) as DiagramNodeStatus } : {}),
            ...(num(o.x) !== undefined ? { x: num(o.x) } : {}),
            ...(num(o.y) !== undefined ? { y: num(o.y) } : {}),
            ...(ref ? { ref } : {}),
            ...(color ? { color } : {}),
            ...(str(o.icon) ? { icon: str(o.icon) } : {}),
            ...(str(o.tech) ? { tech: str(o.tech) } : {}),
            ...(str(o.description) ? { description: str(o.description) } : {}),
            ...(str(o.group) ? { group: str(o.group) } : {}),
          };
        })
        .filter((n): n is DiagramNode => n !== null)
    : [];
  const edges: DiagramEdge[] = Array.isArray(raw.edges)
    ? raw.edges
        .map((e, i): DiagramEdge | null => {
          const o = asObj(e);
          const from = str(o?.from);
          const to = str(o?.to);
          if (!o || !from || !to) return null;
          const color = normalizeSurfaceColor(str(o.color));
          return {
            id: str(o.id) ?? `${from}->${to}#${i + 1}`,
            from,
            to,
            ...(str(o.label) ? { label: str(o.label) } : {}),
            style: (str(o.style) as DiagramEdgeStyle) ?? 'sync',
            ...(color ? { color } : {}),
          };
        })
        .filter((e): e is DiagramEdge => e !== null)
    : [];
  return { direction, groups, nodes, edges };
}

function normalizeSequence(raw: Record<string, unknown>): SequenceSpec {
  const participants: SequenceParticipant[] = Array.isArray(raw.participants)
    ? raw.participants
        .map((p): SequenceParticipant | null => {
          if (typeof p === 'string' && p.trim()) return { id: p.trim(), label: p.trim(), kind: 'service' };
          const o = asObj(p);
          const id = str(o?.id);
          if (!o || !id) return null;
          const rawKind = str(o.kind);
          const kind: SequenceParticipantKind =
            rawKind === 'db' ? 'database' : ((rawKind as SequenceParticipantKind) ?? 'service');
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          return {
            id,
            label: str(o.label) ?? id,
            kind,
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
          };
        })
        .filter((p): p is SequenceParticipant => p !== null)
    : [];

  const messages: SequenceMessage[] = Array.isArray(raw.messages)
    ? raw.messages
        .map((m, i): SequenceMessage | null => {
          const o = asObj(m);
          const from = str(o?.from);
          const to = str(o?.to);
          if (!o || !from || !to) return null;
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          return {
            id: str(o.id) ?? `m${i + 1}`,
            from,
            to,
            label: str(o.label ?? o.text) ?? '',
            kind: (str(o.kind ?? o.type) as SequenceMessageKind) ?? (from === to ? 'self' : 'sync'),
            ...(str(o.note) ? { note: str(o.note) } : {}),
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
          };
        })
        .filter((m): m is SequenceMessage => m !== null)
    : [];

  const msgIndex = (ref: unknown, fallback: number): number => {
    if (typeof ref === 'number' && Number.isFinite(ref)) return Math.max(0, Math.floor(ref));
    if (typeof ref === 'string') {
      const idx = messages.findIndex((m) => m.id === ref);
      if (idx >= 0) return idx;
    }
    return fallback;
  };

  const fragments: SequenceFragment[] = Array.isArray(raw.fragments)
    ? raw.fragments
        .map((f, i): SequenceFragment | null => {
          const o = asObj(f);
          if (!o) return null;
          const fromIndex =
            typeof o.fromIndex === 'number' ? o.fromIndex : msgIndex(o.from, 0);
          const toIndex =
            typeof o.toIndex === 'number' ? o.toIndex : msgIndex(o.to, fromIndex);
          const rawDividers = Array.isArray(o.dividers)
            ? o.dividers
            : Array.isArray(o.else)
              ? o.else
              : [];
          const dividers: SequenceFragmentDivider[] = rawDividers
            .map((d): SequenceFragmentDivider | null => {
              const rec = asObj(d);
              if (!rec) return null;
              const at =
                typeof rec.beforeMessageIndex === 'number'
                  ? rec.beforeMessageIndex
                  : msgIndex(rec.at, fromIndex + 1);
              return { label: str(rec.label) ?? 'else', beforeMessageIndex: at };
            })
            .filter((d): d is SequenceFragmentDivider => d !== null);
          const color = normalizeSurfaceColor(str(o.color));
          return {
            id: str(o.id) ?? `f${i + 1}`,
            kind: (str(o.kind ?? o.type) as SequenceFragmentKind) ?? 'opt',
            label: str(o.label) ?? '',
            fromIndex: Math.min(fromIndex, toIndex),
            toIndex: Math.max(fromIndex, toIndex),
            ...(dividers.length > 0 ? { dividers } : {}),
            ...(color ? { color } : {}),
          };
        })
        .filter((f): f is SequenceFragment => f !== null)
    : [];

  const activations: SequenceActivation[] | undefined = Array.isArray(raw.activations)
    ? raw.activations
        .map((a): SequenceActivation | null => {
          const o = asObj(a);
          const participant = str(o?.participant);
          if (!o || !participant) return null;
          const fromIndex =
            typeof o.fromIndex === 'number' ? o.fromIndex : msgIndex(o.from, 0);
          const toIndex =
            typeof o.toIndex === 'number' ? o.toIndex : msgIndex(o.to, fromIndex);
          return { participant, fromIndex, toIndex };
        })
        .filter((a): a is SequenceActivation => a !== null)
    : undefined;

  return {
    participants,
    messages,
    ...(fragments.length > 0 ? { fragments } : {}),
    ...(activations ? { activations } : {}),
  };
}

function parseErdEndpoint(raw: unknown): { table: string; column?: string } {
  if (typeof raw === 'string') {
    const dot = raw.lastIndexOf('.');
    if (dot > 0) return { table: raw.slice(0, dot), column: raw.slice(dot + 1) };
    return { table: raw };
  }
  const o = asObj(raw);
  if (o) {
    return { table: str(o.table) ?? '', column: str(o.column) };
  }
  return { table: '' };
}

function normalizeErd(raw: Record<string, unknown>): ErdSpec {
  const tables: ErdTable[] = Array.isArray(raw.tables)
    ? raw.tables
        .map((t): ErdTable | null => {
          const o = asObj(t);
          const id = str(o?.id) ?? str(o?.name);
          if (!o || !id) return null;
          const columns: ErdColumn[] = Array.isArray(o.columns)
            ? o.columns
                .map((c): ErdColumn | null => {
                  if (typeof c === 'string' && c.trim()) return { name: c.trim() };
                  const co = asObj(c);
                  const name = str(co?.name);
                  if (!co || !name) return null;
                  let fk: string | boolean | undefined;
                  if (typeof co.fk === 'string' || typeof co.fk === 'boolean') {
                    fk = co.fk;
                  } else if (asObj(co.fk)) {
                    const fkObj = co.fk as Record<string, unknown>;
                    const tbl = str(fkObj.table);
                    const col = str(fkObj.column);
                    if (tbl) fk = col ? `${tbl}.${col}` : tbl;
                  }
                  return {
                    name,
                    ...(str(co.type) ? { type: str(co.type) } : {}),
                    ...(co.pk === true ? { pk: true } : {}),
                    ...(fk !== undefined ? { fk } : {}),
                    ...(co.nullable === true ? { nullable: true } : {}),
                    ...(co.unique === true ? { unique: true } : {}),
                    ...(str(co.note) ? { note: str(co.note) } : {}),
                  };
                })
                .filter((c): c is ErdColumn => c !== null)
            : [];
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          return {
            id,
            label: str(o.label ?? o.name) ?? id,
            columns,
            ...(num(o.x) !== undefined ? { x: num(o.x) } : {}),
            ...(num(o.y) !== undefined ? { y: num(o.y) } : {}),
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
            ...(str(o.note) ? { note: str(o.note) } : {}),
          };
        })
        .filter((t): t is ErdTable => t !== null)
    : [];

  const relations: ErdRelation[] = Array.isArray(raw.relations)
    ? raw.relations
        .map((r, i): ErdRelation | null => {
          const o = asObj(r);
          if (!o) return null;
          const fromEnd = parseErdEndpoint(o.from);
          const toEnd = parseErdEndpoint(o.to);
          const from = fromEnd.table;
          const to = toEnd.table;
          if (!from || !to) return null;
          const color = normalizeSurfaceColor(str(o.color));
          return {
            id: str(o.id) ?? `${from}->${to}#${i + 1}`,
            from,
            ...(str(o.fromColumn) ?? fromEnd.column
              ? { fromColumn: str(o.fromColumn) ?? fromEnd.column }
              : {}),
            to,
            ...(str(o.toColumn) ?? toEnd.column
              ? { toColumn: str(o.toColumn) ?? toEnd.column }
              : {}),
            cardinality: (str(o.cardinality) as ErdCardinality) ?? '1-n',
            ...(str(o.label) ? { label: str(o.label) } : {}),
            ...(color ? { color } : {}),
          };
        })
        .filter((r): r is ErdRelation => r !== null)
    : [];

  return { tables, relations };
}

function normalizeState(raw: Record<string, unknown>): StateSpec {
  const direction: DiagramDirection =
    typeof raw.direction === 'string' && raw.direction.toUpperCase() === 'TB' ? 'TB' : 'LR';
  const groups: StateGroup[] = Array.isArray(raw.groups)
    ? raw.groups
        .map((g): StateGroup | null => {
          const o = asObj(g);
          const id = str(o?.id);
          if (!o || !id) return null;
          const color = normalizeSurfaceColor(str(o.color));
          return { id, label: str(o.label) ?? id, ...(color ? { color } : {}) };
        })
        .filter((g): g is StateGroup => g !== null)
    : [];
  const states: StateNode[] = Array.isArray(raw.states)
    ? raw.states
        .map((s): StateNode | null => {
          if (typeof s === 'string' && s.trim()) return { id: s.trim(), label: s.trim(), kind: 'normal' };
          const o = asObj(s);
          const id = str(o?.id) ?? str(o?.label);
          if (!o || !id) return null;
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          return {
            id,
            label: str(o.label) ?? id,
            kind: (str(o.kind) as StateNodeKind) ?? 'normal',
            ...(str(o.description) ? { description: str(o.description) } : {}),
            ...(str(o.group) ? { group: str(o.group) } : {}),
            ...(num(o.x) !== undefined ? { x: num(o.x) } : {}),
            ...(num(o.y) !== undefined ? { y: num(o.y) } : {}),
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
          };
        })
        .filter((s): s is StateNode => s !== null)
    : [];
  const transitions: StateTransition[] = Array.isArray(raw.transitions)
    ? raw.transitions
        .map((t, i): StateTransition | null => {
          const o = asObj(t);
          const from = str(o?.from);
          const to = str(o?.to);
          if (!o || !from || !to) return null;
          const color = normalizeSurfaceColor(str(o.color));
          return {
            id: str(o.id) ?? `${from}->${to}#${i + 1}`,
            from,
            to,
            ...(str(o.event ?? o.label) ? { event: str(o.event ?? o.label) } : {}),
            ...(str(o.guard) ? { guard: str(o.guard) } : {}),
            ...(str(o.action) ? { action: str(o.action) } : {}),
            ...(color ? { color } : {}),
          };
        })
        .filter((t): t is StateTransition => t !== null)
    : [];
  return {
    direction,
    groups,
    states,
    transitions,
    ...(str(raw.current) ? { current: str(raw.current) } : {}),
  };
}

function normalizeTimeline(raw: Record<string, unknown>): TimelineSpec {
  const tasks: TimelineTask[] = Array.isArray(raw.tasks)
    ? raw.tasks
        .map((t, i): TimelineTask | null => {
          const o = asObj(t);
          if (!o) return null;
          const id = str(o.id) ?? `task-${i + 1}`;
          const start = str(o.start) ?? new Date().toISOString().slice(0, 10);
          const end = str(o.end) ?? start;
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          const dependsOn = Array.isArray(o.dependsOn)
            ? o.dependsOn.filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
            : undefined;
          return {
            id,
            label: str(o.label ?? o.name) ?? id,
            start,
            end,
            ...(num(o.progress) !== undefined ? { progress: num(o.progress) } : {}),
            ...(str(o.group) ? { group: str(o.group) } : {}),
            ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
            ...(o.milestone === true ? { milestone: true } : {}),
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
            ...(str(o.note) ? { note: str(o.note) } : {}),
          };
        })
        .filter((t): t is TimelineTask => t !== null)
    : [];
  return { tasks, ...(str(raw.today) ? { today: str(raw.today) } : {}) };
}

function normalizeTable(raw: Record<string, unknown>): TableSpec {
  const columns: TableColumn[] = Array.isArray(raw.columns)
    ? raw.columns
        .map((c, i): TableColumn | null => {
          if (typeof c === 'string' && c.trim()) return { key: c.trim(), label: c.trim(), type: 'text' };
          const o = asObj(c);
          if (!o) return null;
          const key = str(o.key ?? o.id) ?? `col_${i + 1}`;
          return {
            key,
            label: str(o.label) ?? key,
            type: (str(o.type) as TableColumnType) ?? 'text',
            ...(typeof o.sortable === 'boolean' ? { sortable: o.sortable } : {}),
            ...(typeof o.editable === 'boolean' ? { editable: o.editable } : {}),
            ...(num(o.width) !== undefined ? { width: num(o.width) } : {}),
            ...(o.align === 'left' || o.align === 'center' || o.align === 'right'
              ? { align: o.align }
              : {}),
          };
        })
        .filter((c): c is TableColumn => c !== null)
    : [];
  const selectionSet = new Set(
    Array.isArray(raw.selection)
      ? raw.selection.filter((id): id is string => typeof id === 'string')
      : []
  );
  const rows: TableRow[] = Array.isArray(raw.rows)
    ? raw.rows
        .map((r, i): TableRow | null => {
          const o = asObj(r);
          if (!o) return null;
          const id = str(o.id) ?? `row-${i + 1}`;
          const rawCells = asObj(o.cells) ?? o;
          const cells: Record<string, TableCellValue> = {};
          for (const col of columns) {
            const val = rawCells[col.key];
            if (val !== undefined) {
              const objVal = asObj(val);
              if (objVal && typeof objVal.url === 'string') {
                cells[col.key] = {
                  label: str(objVal.text ?? objVal.label) ?? objVal.url,
                  href: objVal.url,
                };
              } else {
                cells[col.key] = val as TableCellValue;
              }
            }
          }
          const ref = parseCodeRef(o.ref);
          return {
            id,
            cells,
            ...(ref ? { ref } : {}),
            ...(o.selected === true || selectionSet.has(id) ? { selected: true } : {}),
          };
        })
        .filter((r): r is TableRow => r !== null)
    : [];
  return {
    columns,
    rows,
    ...(typeof raw.editable === 'boolean' ? { editable: raw.editable } : {}),
    ...(typeof raw.searchable === 'boolean' ? { searchable: raw.searchable } : {}),
    ...(typeof raw.selectable === 'boolean' ? { selectable: raw.selectable } : {}),
    ...(str(raw.caption) ? { caption: str(raw.caption) } : {}),
  };
}

function normalizeForm(raw: Record<string, unknown>): FormSpec {
  const fields: FormField[] = Array.isArray(raw.fields)
    ? raw.fields
        .map((f, i): FormField | null => {
          const o = asObj(f);
          if (!o) return null;
          const name = str(o.name ?? o.id) ?? `field_${i + 1}`;
          const options = Array.isArray(o.options)
            ? o.options
                .map((opt): string | FormFieldOption | null => {
                  if (typeof opt === 'string') return opt;
                  const oo = asObj(opt);
                  if (!oo) return null;
                  const value = str(oo.value) ?? str(oo.label);
                  if (!value) return null;
                  return {
                    value,
                    label: str(oo.label) ?? value,
                    ...(str(oo.description) ? { description: str(oo.description) } : {}),
                  };
                })
                .filter((opt): opt is string | FormFieldOption => opt !== null)
            : undefined;
          return {
            name,
            label: str(o.label) ?? name,
            type: (str(o.type) as FormFieldType) ?? 'text',
            ...(o.required === true ? { required: true } : {}),
            ...(str(o.placeholder) ? { placeholder: str(o.placeholder) } : {}),
            ...(str(o.description ?? o.help) ? { description: str(o.description ?? o.help) } : {}),
            ...(options ? { options } : {}),
            ...(num(o.min) !== undefined ? { min: num(o.min) } : {}),
            ...(num(o.max) !== undefined ? { max: num(o.max) } : {}),
            ...(num(o.step) !== undefined ? { step: num(o.step) } : {}),
            ...(o.custom === true ? { custom: true } : {}),
            ...(o.defaultValue !== undefined
              ? { defaultValue: o.defaultValue }
              : o.default !== undefined
                ? { defaultValue: o.default }
                : {}),
          };
        })
        .filter((f): f is FormField => f !== null)
    : [];
  const values = asObj(raw.values) ? { ...(raw.values as Record<string, unknown>) } : {};
  return {
    ...(str(raw.description) ? { description: str(raw.description) } : {}),
    fields,
    values,
    ...(raw.submitted === true ? { submitted: true } : {}),
    ...(str(raw.submitLabel) ? { submitLabel: str(raw.submitLabel) } : {}),
  };
}

function normalizeChecklist(raw: Record<string, unknown>): ChecklistSpec {
  const items: ChecklistItem[] = Array.isArray(raw.items)
    ? raw.items
        .map((it, i): ChecklistItem | null => {
          const o = asObj(it);
          if (!o) return null;
          const id = str(o.id) ?? `item-${i + 1}`;
          const status = str(o.status) as ChecklistItemStatus | undefined;
          const done = typeof o.done === 'boolean' ? o.done : status === 'done';
          const ref = parseCodeRef(o.ref);
          const subItems = Array.isArray(o.items)
            ? o.items
                .map((sub, j) => {
                  const so = asObj(sub);
                  if (!so) return null;
                  const sid = str(so.id) ?? `${id}-${j + 1}`;
                  const sStatus = str(so.status) as ChecklistItemStatus | undefined;
                  const sRef = parseCodeRef(so.ref);
                  return {
                    id: sid,
                    label: str(so.label) ?? sid,
                    done: typeof so.done === 'boolean' ? so.done : sStatus === 'done',
                    ...(sStatus ? { status: sStatus } : {}),
                    ...(str(so.note) ? { note: str(so.note) } : {}),
                    ...(sRef ? { ref: sRef } : {}),
                  };
                })
                .filter((s): s is NonNullable<typeof s> => s !== null)
            : undefined;
          return {
            id,
            label: str(o.label) ?? id,
            done,
            ...(status ? { status } : {}),
            ...(str(o.note) ? { note: str(o.note) } : {}),
            ...(ref ? { ref } : {}),
            ...(subItems && subItems.length > 0 ? { items: subItems } : {}),
            ...(status === 'skipped' || o.skipped === true ? { skipped: true } : {}),
          };
        })
        .filter((it): it is ChecklistItem => it !== null)
    : [];
  const runRaw = raw.run;
  const run: ChecklistRunMode | undefined =
    runRaw === true
      ? 'idle'
      : runRaw === 'idle' || runRaw === 'all' || runRaw === 'step'
        ? runRaw
        : undefined;
  return {
    items,
    ...(run ? { run, runnable: true } : raw.runnable === true ? { run: 'idle', runnable: true } : {}),
    ...(str(raw.currentItemId) ? { currentItemId: str(raw.currentItemId) } : {}),
  };
}

function normalizeKanban(raw: Record<string, unknown>): KanbanSpec {
  const columns: KanbanColumn[] = Array.isArray(raw.columns)
    ? raw.columns
        .map((c, i): KanbanColumn | null => {
          if (typeof c === 'string' && c.trim()) return { id: c.trim(), label: c.trim() };
          const o = asObj(c);
          if (!o) return null;
          const id = str(o.id) ?? `col-${i + 1}`;
          const color = normalizeSurfaceColor(str(o.color));
          return {
            id,
            label: str(o.label) ?? id,
            ...(num(o.limit) !== undefined ? { limit: num(o.limit) } : {}),
            ...(o.starts === true ? { starts: true } : {}),
            ...(color ? { color } : {}),
          };
        })
        .filter((c): c is KanbanColumn => c !== null)
    : [];
  const firstCol = columns[0]?.id ?? 'todo';
  const cards: KanbanCard[] = Array.isArray(raw.cards)
    ? raw.cards
        .map((c, i): KanbanCard | null => {
          const o = asObj(c);
          if (!o) return null;
          const id = str(o.id) ?? `card-${i + 1}`;
          const color = normalizeSurfaceColor(str(o.color));
          const ref = parseCodeRef(o.ref);
          const agentVal =
            typeof o.agent === 'string'
              ? o.agent
              : asObj(o.agent)
                ? str((o.agent as Record<string, unknown>).name) ?? str((o.agent as Record<string, unknown>).task)
                : undefined;
          const tags = Array.isArray(o.tags)
            ? o.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            : undefined;
          return {
            id,
            column: str(o.column) ?? firstCol,
            title: str(o.title ?? o.label) ?? id,
            ...(str(o.description) ? { description: str(o.description) } : {}),
            ...(tags && tags.length > 0 ? { tags } : {}),
            ...(str(o.assignee) ? { assignee: str(o.assignee) } : {}),
            ...(color ? { color } : {}),
            ...(ref ? { ref } : {}),
            ...(agentVal ? { agent: agentVal } : {}),
            ...(str(o.agentId) ? { agentId: str(o.agentId) } : {}),
          };
        })
        .filter((c): c is KanbanCard => c !== null)
    : [];
  return { columns, cards };
}

function normalizeChart(raw: Record<string, unknown>): ChartSpec {
  const chartType = (str(raw.chartType ?? raw.type) as ChartType) ?? 'bar';
  const categories = Array.isArray(raw.categories ?? raw.labels)
    ? ((raw.categories ?? raw.labels) as unknown[]).map((l) => String(l ?? ''))
    : undefined;
  const series: ChartSeries[] = Array.isArray(raw.series)
    ? raw.series
        .map((s, i): ChartSeries | null => {
          const o = asObj(s);
          if (!o) return null;
          const rawData = Array.isArray(o.data)
            ? o.data
            : Array.isArray(o.values)
              ? o.values
              : Array.isArray(o.points)
                ? o.points
                : [];
          const data: Array<number | ChartPoint> = rawData
            .map((pt): number | ChartPoint | null => {
              if (typeof pt === 'number' && Number.isFinite(pt)) return pt;
              if (Array.isArray(pt) && pt.length >= 2) {
                const x = typeof pt[0] === 'number' || typeof pt[0] === 'string' ? pt[0] : 0;
                const y = Number(pt[1]);
                return Number.isFinite(y) ? { x, y } : null;
              }
              const po = asObj(pt);
              if (po && typeof po.y === 'number' && Number.isFinite(po.y)) {
                return {
                  x: typeof po.x === 'number' || typeof po.x === 'string' ? po.x : 0,
                  y: po.y,
                  ...(str(po.label) ? { label: str(po.label) } : {}),
                };
              }
              return null;
            })
            .filter((pt): pt is number | ChartPoint => pt !== null);
          const color = normalizeSurfaceColor(str(o.color));
          return {
            ...(str(o.id) ? { id: str(o.id) } : {}),
            name: str(o.name ?? o.label) ?? `Series ${i + 1}`,
            ...(color ? { color } : {}),
            data,
          };
        })
        .filter((s): s is ChartSeries => s !== null)
    : [];
  return {
    chartType,
    ...(categories ? { categories } : {}),
    series,
    ...(raw.stacked === true ? { stacked: true } : {}),
    ...(str(raw.unit) ? { unit: str(raw.unit) } : {}),
    ...(str(raw.xLabel ?? raw.xTitle) ? { xLabel: str(raw.xLabel ?? raw.xTitle) } : {}),
    ...(str(raw.yLabel ?? raw.yTitle) ? { yLabel: str(raw.yLabel ?? raw.yTitle) } : {}),
    ...(num(raw.height) !== undefined ? { height: num(raw.height) } : {}),
    ...(typeof raw.showLegend === 'boolean' ? { showLegend: raw.showLegend } : {}),
    ...(typeof raw.showValues === 'boolean' ? { showValues: raw.showValues } : {}),
  };
}

function normalizeReview(raw: Record<string, unknown>): ReviewSpec {
  const files: ReviewFile[] = Array.isArray(raw.files)
    ? raw.files
        .map((f): ReviewFile | null => {
          const o = asObj(f);
          const path = str(o?.path);
          if (!o || !path) return null;
          const hunks: ReviewHunk[] = Array.isArray(o.hunks)
            ? o.hunks
                .map((h, i): ReviewHunk | null => {
                  const ho = asObj(h);
                  if (!ho) return null;
                  const oldStart = num(ho.oldStart) ?? 1;
                  const newStart = num(ho.newStart) ?? 1;
                  let curOld = oldStart;
                  let curNew = newStart;
                  const lines: ReviewDiffLine[] = Array.isArray(ho.lines)
                    ? ho.lines.map((l): ReviewDiffLine => {
                        if (typeof l === 'string') {
                          const prefix = l.charAt(0);
                          if (prefix === '+') {
                            const out: ReviewDiffLine = { type: 'add', content: l.slice(1), newLine: curNew++ };
                            return out;
                          }
                          if (prefix === '-') {
                            const out: ReviewDiffLine = { type: 'del', content: l.slice(1), oldLine: curOld++ };
                            return out;
                          }
                          const content = prefix === ' ' ? l.slice(1) : l;
                          return { type: 'context', content, oldLine: curOld++, newLine: curNew++ };
                        }
                        const lo = asObj(l) ?? {};
                        const k = str(lo.type ?? lo.kind) ?? 'context';
                        const content = typeof lo.content === 'string' ? lo.content : typeof lo.text === 'string' ? lo.text : '';
                        if (k === 'add') return { type: 'add', content, newLine: num(lo.newLine) ?? curNew++ };
                        if (k === 'del') return { type: 'del', content, oldLine: num(lo.oldLine) ?? curOld++ };
                        return {
                          type: 'context',
                          content,
                          oldLine: num(lo.oldLine) ?? curOld++,
                          newLine: num(lo.newLine) ?? curNew++,
                        };
                      })
                    : [];
                  const oldLines = num(ho.oldLines) ?? lines.filter((l) => l.type !== 'add').length;
                  const newLines = num(ho.newLines) ?? lines.filter((l) => l.type !== 'del').length;
                  const rawDec = str(ho.decision);
                  const decision: ReviewHunkDecision | undefined =
                    rawDec === 'accepted' || rawDec === 'accept'
                      ? 'accept'
                      : rawDec === 'rejected' || rawDec === 'reject'
                        ? 'reject'
                        : rawDec === 'comment'
                          ? 'comment'
                          : undefined;
                  return {
                    id: str(ho.id) ?? `h${i + 1}`,
                    header: str(ho.header) ?? `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
                    oldStart,
                    oldLines,
                    newStart,
                    newLines,
                    lines,
                    ...(decision ? { decision } : {}),
                    ...(str(ho.comment) ? { comment: str(ho.comment) } : {}),
                    ...(ho.applied === true ? { applied: true } : {}),
                  };
                })
                .filter((h): h is ReviewHunk => h !== null)
            : [];
          return {
            path,
            ...(str(o.status) ? { status: str(o.status) as ReviewFile['status'] } : {}),
            hunks,
          };
        })
        .filter((f): f is ReviewFile => f !== null)
    : [];
  return {
    ...(str(raw.summary) ? { summary: str(raw.summary) } : {}),
    files,
  };
}

function normalizeHtml(raw: Record<string, unknown>): HtmlSpec {
  const rawCsp = raw.csp;
  let csp: HtmlCspPolicy | string[] | undefined;
  if (Array.isArray(rawCsp)) {
    csp = rawCsp.filter((v): v is string => typeof v === 'string');
  } else if (asObj(rawCsp)) {
    const co = rawCsp as Record<string, unknown>;
    const strArr = (v: unknown): string[] | undefined =>
      Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined;
    const connectSrc = strArr(co.connectSrc ?? co.connectDomains);
    const resourceDomains = strArr(co.resourceDomains);
    const imgSrc = strArr(co.imgSrc) ?? resourceDomains;
    const fontSrc = strArr(co.fontSrc) ?? resourceDomains;
    const styleSrc = strArr(co.styleSrc) ?? resourceDomains;
    const scriptSrc = strArr(co.scriptSrc) ?? resourceDomains;
    const frameSrc = strArr(co.frameSrc ?? co.frameDomains);
    csp = {
      ...(connectSrc ? { connectSrc } : {}),
      ...(imgSrc ? { imgSrc } : {}),
      ...(fontSrc ? { fontSrc } : {}),
      ...(styleSrc ? { styleSrc } : {}),
      ...(scriptSrc ? { scriptSrc } : {}),
      ...(frameSrc ? { frameSrc } : {}),
    };
  }
  return {
    html: typeof raw.html === 'string' ? raw.html : '',
    ...(num(raw.height) !== undefined ? { height: num(raw.height) } : {}),
    ...(asObj(raw.data) ? { data: raw.data as Record<string, unknown> } : {}),
    ...(csp ? { csp } : {}),
  };
}

/** Normalizes any raw backend/MCP `surfaceSpec` JSON into the canonical frontend `SurfaceSpec`. */
export function normalizeSurfaceSpec<K extends SurfaceKind>(
  kind: K,
  raw: unknown
): SurfaceSpecByKind[K] {
  const o = asObj(raw) ?? {};
  switch (kind) {
    case 'diagram':
      return normalizeDiagram(o) as SurfaceSpecByKind[K];
    case 'sequence':
      return normalizeSequence(o) as SurfaceSpecByKind[K];
    case 'erd':
      return normalizeErd(o) as SurfaceSpecByKind[K];
    case 'state':
      return normalizeState(o) as SurfaceSpecByKind[K];
    case 'timeline':
      return normalizeTimeline(o) as SurfaceSpecByKind[K];
    case 'table':
      return normalizeTable(o) as SurfaceSpecByKind[K];
    case 'form':
      return normalizeForm(o) as SurfaceSpecByKind[K];
    case 'checklist':
      return normalizeChecklist(o) as SurfaceSpecByKind[K];
    case 'kanban':
      return normalizeKanban(o) as SurfaceSpecByKind[K];
    case 'chart':
      return normalizeChart(o) as SurfaceSpecByKind[K];
    case 'review':
      return normalizeReview(o) as SurfaceSpecByKind[K];
    case 'html':
      return normalizeHtml(o) as SurfaceSpecByKind[K];
  }
}

export {
  serializeSurfaceSpecForBackend,
  viewSpecToSurfaceSnapshot,
} from './surfaceWireSerialize';
