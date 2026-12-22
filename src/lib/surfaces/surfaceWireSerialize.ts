/**
 * Serialization & snapshot conversion helpers bridging frontend `SurfaceSpec`
 * objects with persisted backend `ShowViewSpec` records.
 */

import { normalizeSurfaceSpec } from './surfaceWireAdapter';
import type {
  ChartSpec,
  ErdSpec,
  FormSpec,
  ReviewSpec,
  SequenceSpec,
  SurfaceEventKind,
  SurfaceEventRecord,
  SurfaceKind,
  SurfaceSnapshot,
  SurfaceSpec,
  TableSpec,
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

/** Converts a frontend `SurfaceSpec` into the canonical backend wire shape accepted by `kite-show`. */
export function serializeSurfaceSpecForBackend(
  kind: SurfaceKind,
  spec: SurfaceSpec
): Record<string, unknown> {
  if (kind === 'form') {
    const f = spec as FormSpec;
    return {
      ...(f.description ? { description: f.description } : {}),
      ...(f.submitLabel ? { submitLabel: f.submitLabel } : {}),
      fields: f.fields.map((field) => ({
        id: field.name,
        type: field.type,
        label: field.label,
        ...(field.description ? { help: field.description } : {}),
        ...(field.placeholder ? { placeholder: field.placeholder } : {}),
        ...(field.required ? { required: true } : {}),
        ...(field.custom ? { custom: true } : {}),
        ...(field.options ? { options: field.options } : {}),
        ...(field.min !== undefined ? { min: field.min } : {}),
        ...(field.max !== undefined ? { max: field.max } : {}),
        ...(field.step !== undefined ? { step: field.step } : {}),
        ...(field.defaultValue !== undefined ? { default: field.defaultValue } : {}),
      })),
      values: f.values,
      submitted: Boolean(f.submitted),
    };
  }
  if (kind === 'erd') {
    const e = spec as ErdSpec;
    return {
      tables: e.tables.map((t) => ({
        id: t.id,
        name: t.label,
        columns: t.columns.map((c) => ({
          name: c.name,
          ...(c.type ? { type: c.type } : {}),
          ...(c.pk ? { pk: true } : {}),
          ...(typeof c.fk === 'string' && c.fk ? { fk: c.fk } : {}),
          ...(c.nullable ? { nullable: true } : {}),
          ...(c.unique ? { unique: true } : {}),
          ...(c.note ? { note: c.note } : {}),
        })),
        ...(t.x !== undefined ? { x: t.x } : {}),
        ...(t.y !== undefined ? { y: t.y } : {}),
        ...(t.color ? { color: t.color } : {}),
        ...(t.ref ? { ref: t.ref } : {}),
        ...(t.note ? { note: t.note } : {}),
      })),
      relations: e.relations.map((r) => ({
        id: r.id,
        from: r.fromColumn ? `${r.from}.${r.fromColumn}` : `${r.from}.id`,
        to: r.toColumn ? `${r.to}.${r.toColumn}` : `${r.to}.id`,
        cardinality: r.cardinality,
        ...(r.label ? { label: r.label } : {}),
      })),
    };
  }
  if (kind === 'sequence') {
    const s = spec as SequenceSpec;
    return {
      participants: s.participants.map((p) => ({
        id: p.id,
        label: p.label,
        kind: p.kind === 'database' ? 'db' : p.kind ?? 'service',
        ...(p.color ? { color: p.color } : {}),
      })),
      messages: s.messages.map((m) => ({
        id: m.id,
        from: m.from,
        to: m.to,
        label: m.label,
        kind: m.kind ?? 'sync',
        ...(m.note ? { note: m.note } : {}),
      })),
      ...(s.fragments
        ? {
            fragments: s.fragments.map((f) => ({
              id: f.id,
              kind: f.kind,
              label: f.label,
              from: s.messages[f.fromIndex]?.id ?? f.fromIndex + 1,
              to: s.messages[f.toIndex]?.id ?? f.toIndex + 1,
              ...(f.dividers
                ? {
                    else: f.dividers.map((d) => ({
                      at: s.messages[d.beforeMessageIndex]?.id ?? d.beforeMessageIndex + 1,
                      label: d.label,
                    })),
                  }
                : {}),
            })),
          }
        : {}),
    };
  }
  if (kind === 'review') {
    const r = spec as ReviewSpec;
    return {
      ...(r.summary ? { summary: r.summary } : {}),
      files: r.files.map((file) => ({
        path: file.path,
        ...(file.status ? { status: file.status } : {}),
        hunks: file.hunks.map((h) => ({
          id: h.id,
          header: h.header,
          oldStart: h.oldStart,
          newStart: h.newStart,
          lines: h.lines.map((l) => ({ kind: l.type, text: l.content })),
          ...(h.decision === 'accept'
            ? { decision: 'accepted' }
            : h.decision === 'reject'
              ? { decision: 'rejected' }
              : {}),
          ...(h.comment ? { comment: h.comment } : {}),
          ...(h.applied ? { applied: true } : {}),
        })),
      })),
    };
  }
  if (kind === 'table') {
    const t = spec as TableSpec;
    const selection = t.rows.filter((r) => r.selected).map((r) => r.id);
    return {
      columns: t.columns.map((c) => ({
        key: c.key,
        label: c.label,
        type: c.type === 'code' || c.type === 'boolean' ? 'text' : c.type ?? 'text',
        ...(c.align ? { align: c.align } : {}),
      })),
      rows: t.rows.map((r) => ({
        id: r.id,
        cells: r.cells,
        ...(r.ref ? { ref: r.ref } : {}),
      })),
      editable: Boolean(t.editable),
      selectable: t.selectable !== false,
      selection,
    };
  }
  if (kind === 'chart') {
    const c = spec as ChartSpec;
    return {
      type: c.chartType,
      ...(c.categories ? { labels: c.categories } : {}),
      series: c.series.map((s) =>
        c.chartType === 'scatter'
          ? {
              name: s.name,
              points: s.data.map((d) => (typeof d === 'number' ? [0, d] : [Number(d.x) || 0, d.y])),
            }
          : {
              name: s.name,
              values: s.data.map((d) => (typeof d === 'number' ? d : d.y)),
            }
      ),
      ...(c.stacked ? { stacked: true } : {}),
      ...(c.unit ? { unit: c.unit } : {}),
      ...(c.xLabel ? { xTitle: c.xLabel } : {}),
      ...(c.yLabel ? { yTitle: c.yLabel } : {}),
    };
  }
  return spec as unknown as Record<string, unknown>;
}

/** Converts a persisted backend `ShowViewSpec` with `surfaceKind` into a typed `SurfaceSnapshot`. */
export function viewSpecToSurfaceSnapshot(raw: unknown): SurfaceSnapshot | null {
  const o = asObj(raw);
  if (!o) return null;
  const kind = str(o.surfaceKind ?? o.surface_kind) as SurfaceKind | undefined;
  if (!kind) return null;
  const id = str(o.pane ?? o.id) ?? 'surface';
  const threadId = str(o.threadId ?? o.thread_id) ?? 'default';
  const title = str(o.title) ?? id;
  const version = num(o.version) ?? 1;
  const updatedAt = num(o.updatedAt ?? o.updated_at ?? o.at) ?? Date.now();
  const closed = o.closed === true;
  const spec = normalizeSurfaceSpec(kind, o.surfaceSpec ?? o.surface_spec);
  const rawEvents = Array.isArray(o.events) ? o.events : [];
  const events: SurfaceEventRecord[] = rawEvents
    .map((ev, idx): SurfaceEventRecord | null => {
      const eo = asObj(ev);
      if (!eo) return null;
      const summaryLines = Array.isArray(eo.summary)
        ? eo.summary.filter((s): s is string => typeof s === 'string')
        : typeof eo.summary === 'string'
          ? [eo.summary]
          : [];
      const op = str(eo.op ?? eo.kind) ?? 'edit';
      const mappedKind: SurfaceEventKind =
        op === 'docs' || op === 'export_docs'
          ? 'export_docs'
          : op === 'form_submit'
            ? 'form_submit'
            : op === 'checklist_run'
              ? 'checklist_run'
              : op === 'kanban_dispatch'
                ? 'kanban_dispatch'
                : op === 'review_decide'
                  ? 'review_decide'
                  : op === 'html_message'
                    ? 'html_message'
                    : 'edit';
      return {
        id: str(eo.id) ?? `ev-${idx + 1}`,
        version: num(eo.version) ?? version,
        kind: mappedKind,
        summary: summaryLines.join(' · ') || str(eo.prompt) || '',
        ...(str(eo.note) ? { note: str(eo.note) } : {}),
        at: num(eo.at) ?? updatedAt,
      };
    })
    .filter((e): e is SurfaceEventRecord => e !== null);

  return {
    id,
    threadId,
    kind,
    title,
    version,
    spec,
    closed,
    events,
    updatedAt,
    ...(str(o.cwd) ? { cwd: str(o.cwd) } : {}),
  };
}
