/**
 * Deterministic layout engines for structured canvas surfaces:
 * ERD (`layoutErd`), Sequence (`layoutSequence`), and Timeline (`layoutTimeline`).
 */

import { buildRoundedOrthoPath, EDGE_CORNER_RADIUS, type Point, type Rect } from './layoutDiagram';
import type { ErdCardinality, ErdSpec, SequenceSpec, TimelineSpec } from './types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------
// ERD Layout
// ---------------------------------------------------------------------------

export interface ErdColumnAnchor {
  left: Point;
  right: Point;
  y: number;
}

export interface ErdRelationRoute {
  id: string;
  from: string;
  to: string;
  cardinality: ErdCardinality;
  d: string;
  points: Point[];
  start: Point;
  end: Point;
  startDir: Point;
  endDir: Point;
  labelPos: Point;
}

export interface ErdLayout {
  bounds: Rect;
  tables: Map<string, Rect>;
  columnAnchors: Map<string, Map<string, ErdColumnAnchor>>;
  relations: Map<string, ErdRelationRoute>;
}

const ERD_TABLE_W = 248;
const ERD_HEADER_H = 36;
const ERD_ROW_H = 26;
const ERD_BOTTOM_PAD = 10;
const ERD_COL_GAP = 116;
const ERD_ROW_GAP = 56;
const ERD_PAD = 32;

/** Computes grid/layered table card placement and crow's-foot orthogonal relation routes. */
export function layoutErd(spec: ErdSpec): ErdLayout {
  const tables = new Map<string, Rect>();
  const columnAnchors = new Map<string, Map<string, ErdColumnAnchor>>();
  const relations = new Map<string, ErdRelationRoute>();

  const count = spec.tables.length;
  const colsPerRow = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(count || 1))));

  // Order tables by connectivity (most connected first) for cleaner crossings
  const degree = new Map<string, number>();
  for (const t of spec.tables) degree.set(t.id, 0);
  for (const r of spec.relations) {
    degree.set(r.from, (degree.get(r.from) ?? 0) + 1);
    degree.set(r.to, (degree.get(r.to) ?? 0) + 1);
  }
  const ordered = [...spec.tables].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));

  const rowHeights: number[] = [];
  ordered.forEach((t, idx) => {
    const rowIdx = Math.floor(idx / colsPerRow);
    const h = ERD_HEADER_H + Math.max(1, t.columns.length) * ERD_ROW_H + ERD_BOTTOM_PAD;
    rowHeights[rowIdx] = Math.max(rowHeights[rowIdx] ?? 0, h);
  });

  const rowTops: number[] = [];
  let yCursor = ERD_PAD;
  for (let r = 0; r < rowHeights.length; r++) {
    rowTops.push(yCursor);
    yCursor += (rowHeights[r] ?? 120) + ERD_ROW_GAP;
  }

  ordered.forEach((t, idx) => {
    const colIdx = idx % colsPerRow;
    const rowIdx = Math.floor(idx / colsPerRow);
    const h = ERD_HEADER_H + Math.max(1, t.columns.length) * ERD_ROW_H + ERD_BOTTOM_PAD;
    const hasPinned =
      typeof t.x === 'number' &&
      Number.isFinite(t.x) &&
      typeof t.y === 'number' &&
      Number.isFinite(t.y);
    const x = round2(hasPinned ? t.x! : ERD_PAD + colIdx * (ERD_TABLE_W + ERD_COL_GAP));
    const y = round2(hasPinned ? t.y! : rowTops[rowIdx] ?? ERD_PAD);
    const rect: Rect = { x, y, w: ERD_TABLE_W, h };
    tables.set(t.id, rect);

    const anchors = new Map<string, ErdColumnAnchor>();
    t.columns.forEach((col, cIdx) => {
      const cy = round2(y + ERD_HEADER_H + cIdx * ERD_ROW_H + ERD_ROW_H / 2);
      anchors.set(col.name, {
        left: { x, y: cy },
        right: { x: round2(x + ERD_TABLE_W), y: cy },
        y: cy,
      });
    });
    columnAnchors.set(t.id, anchors);
  });

  // Route orthogonal crow's-foot connectors between table columns
  spec.relations.forEach((rel, relIdx) => {
    const srcRect = tables.get(rel.from);
    const dstRect = tables.get(rel.to);
    if (!srcRect || !dstRect) return;

    const srcAnchor = rel.fromColumn
      ? columnAnchors.get(rel.from)?.get(rel.fromColumn)
      : undefined;
    const dstAnchor = rel.toColumn
      ? columnAnchors.get(rel.to)?.get(rel.toColumn)
      : undefined;

    const srcCx = srcRect.x + srcRect.w / 2;
    const dstCx = dstRect.x + dstRect.w / 2;
    const goRight = dstCx >= srcCx;

    const srcY = srcAnchor ? srcAnchor.y : round2(srcRect.y + srcRect.h / 2);
    const dstY = dstAnchor ? dstAnchor.y : round2(dstRect.y + dstRect.h / 2);

    const start: Point = goRight
      ? { x: round2(srcRect.x + srcRect.w), y: srcY }
      : { x: srcRect.x, y: srcY };
    const end: Point = goRight
      ? { x: dstRect.x, y: dstY }
      : { x: round2(dstRect.x + dstRect.w), y: dstY };

    const startDir: Point = goRight ? { x: 1, y: 0 } : { x: -1, y: 0 };
    const endDir: Point = goRight ? { x: -1, y: 0 } : { x: 1, y: 0 };

    const stub = 26 + (relIdx % 3) * 8;
    const p1: Point = { x: round2(start.x + startDir.x * stub), y: start.y };
    const p2: Point = { x: round2(end.x + endDir.x * stub), y: end.y };

    let points: Point[];
    if (rel.from === rel.to) {
      points = [
        start,
        { x: start.x + 36, y: start.y },
        { x: start.x + 36, y: dstY + (Math.abs(dstY - start.y) < 12 ? 28 : 0) },
        { x: start.x, y: dstY + (Math.abs(dstY - start.y) < 12 ? 28 : 0) },
      ];
    } else if ((goRight && p1.x <= p2.x) || (!goRight && p1.x >= p2.x)) {
      const midX = round2((p1.x + p2.x) / 2);
      points = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
    } else {
      const midY = round2((start.y + end.y) / 2);
      points = [start, p1, { x: p1.x, y: midY }, { x: p2.x, y: midY }, p2, end];
    }

    const d = buildRoundedOrthoPath(points, EDGE_CORNER_RADIUS);
    const midPt = points[Math.floor(points.length / 2)] ?? start;
    const prevPt = points[Math.max(0, Math.floor(points.length / 2) - 1)] ?? end;
    const labelPos: Point = {
      x: round2((midPt.x + prevPt.x) / 2),
      y: round2((midPt.y + prevPt.y) / 2 - 8),
    };

    relations.set(rel.id, {
      id: rel.id,
      from: rel.from,
      to: rel.to,
      cardinality: rel.cardinality,
      d,
      points,
      start,
      end,
      startDir,
      endDir,
      labelPos,
    });
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of tables.values()) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  const bounds: Rect = Number.isFinite(minX)
    ? {
        x: round2(minX - ERD_PAD),
        y: round2(minY - ERD_PAD),
        w: round2(maxX - minX + ERD_PAD * 2),
        h: round2(maxY - minY + ERD_PAD * 2),
      }
    : { x: 0, y: 0, w: 420, h: 240 };

  return { bounds, tables, columnAnchors, relations };
}

// ---------------------------------------------------------------------------
// Sequence Layout
// ---------------------------------------------------------------------------

export interface SequenceLifelineLayout {
  id: string;
  x: number;
  headerRect: Rect;
  lifelineTop: number;
  lifelineBottom: number;
}

export interface SequenceMessageLayout {
  id: string;
  index: number;
  fromX: number;
  toX: number;
  y: number;
  isSelf: boolean;
}

export interface SequenceFragmentLayout {
  id: string;
  kind: string;
  label: string;
  rect: Rect;
  dividers: Array<{ label: string; y: number }>;
}

export interface SequenceActivationLayout {
  participant: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SequenceLayout {
  bounds: Rect;
  lifelines: Map<string, SequenceLifelineLayout>;
  messages: SequenceMessageLayout[];
  fragments: SequenceFragmentLayout[];
  activations: SequenceActivationLayout[];
}

const SEQ_LANE_W = 176;
const SEQ_HEADER_W = 136;
const SEQ_HEADER_H = 44;
const SEQ_PAD_X = 40;
const SEQ_PAD_Y = 24;
const SEQ_ROW_GAP = 54;
const SEQ_SELF_EXTRA = 24;
const SEQ_ACTIVATION_W = 12;

/** Computes lifeline X coordinates, message row Y positions, fragments, and activation bars. */
export function layoutSequence(spec: SequenceSpec): SequenceLayout {
  const lifelines = new Map<string, SequenceLifelineLayout>();
  const messageLayouts: SequenceMessageLayout[] = [];
  const fragmentLayouts: SequenceFragmentLayout[] = [];
  const activationLayouts: SequenceActivationLayout[] = [];

  const participantXs = new Map<string, number>();
  spec.participants.forEach((p, idx) => {
    const cx = round2(SEQ_PAD_X + SEQ_LANE_W / 2 + idx * SEQ_LANE_W);
    participantXs.set(p.id, cx);
  });

  let yCursor = SEQ_PAD_Y + SEQ_HEADER_H + 34;
  spec.messages.forEach((msg, idx) => {
    const fromX = participantXs.get(msg.from) ?? SEQ_PAD_X;
    const toX = participantXs.get(msg.to) ?? SEQ_PAD_X;
    const isSelf = msg.from === msg.to || msg.kind === 'self';
    messageLayouts.push({
      id: msg.id,
      index: idx,
      fromX,
      toX,
      y: round2(yCursor),
      isSelf,
    });
    yCursor += SEQ_ROW_GAP + (isSelf ? SEQ_SELF_EXTRA : 0);
  });

  const lifelineTop = SEQ_PAD_Y + SEQ_HEADER_H;
  const lifelineBottom = round2(Math.max(lifelineTop + 80, yCursor + 16));

  spec.participants.forEach((p) => {
    const cx = participantXs.get(p.id) ?? SEQ_PAD_X;
    lifelines.set(p.id, {
      id: p.id,
      x: cx,
      headerRect: {
        x: round2(cx - SEQ_HEADER_W / 2),
        y: SEQ_PAD_Y,
        w: SEQ_HEADER_W,
        h: SEQ_HEADER_H,
      },
      lifelineTop,
      lifelineBottom,
    });
  });

  // Fragment bounding rects
  const totalWidth = Math.max(
    360,
    SEQ_PAD_X * 2 + Math.max(1, spec.participants.length) * SEQ_LANE_W
  );

  for (const frag of spec.fragments ?? []) {
    const startMsg = messageLayouts[Math.max(0, Math.min(frag.fromIndex, messageLayouts.length - 1))];
    const endMsg = messageLayouts[Math.max(0, Math.min(frag.toIndex, messageLayouts.length - 1))];
    if (!startMsg || !endMsg) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = frag.fromIndex; i <= frag.toIndex; i++) {
      const m = messageLayouts[i];
      if (!m) continue;
      minX = Math.min(minX, m.fromX, m.toX);
      maxX = Math.max(maxX, m.fromX, m.toX);
    }
    const left = Number.isFinite(minX) ? Math.max(16, minX - 54) : 16;
    const right = Number.isFinite(maxX) ? Math.min(totalWidth - 16, maxX + 54) : totalWidth - 16;
    const top = round2(startMsg.y - 30);
    const bottom = round2(endMsg.y + (endMsg.isSelf ? 40 : 24));

    const dividers = (frag.dividers ?? [])
      .map((div) => {
        const target = messageLayouts[div.beforeMessageIndex];
        if (!target) return null;
        return { label: div.label, y: round2(target.y - 20) };
      })
      .filter((d): d is { label: string; y: number } => d !== null);

    fragmentLayouts.push({
      id: frag.id,
      kind: frag.kind,
      label: frag.label,
      rect: {
        x: round2(left),
        y: top,
        w: round2(Math.max(140, right - left)),
        h: round2(Math.max(48, bottom - top)),
      },
      dividers,
    });
  }

  // Explicit or derived activation bars
  const sourceActivations =
    spec.activations && spec.activations.length > 0
      ? spec.activations
      : deriveActivations(spec);

  for (const act of sourceActivations) {
    const cx = participantXs.get(act.participant);
    const startMsg = messageLayouts[act.fromIndex];
    const endMsg = messageLayouts[act.toIndex];
    if (cx === undefined || !startMsg || !endMsg) continue;
    const y = round2(startMsg.y - 6);
    const bottom = round2(endMsg.y + (endMsg.isSelf ? 28 : 10));
    activationLayouts.push({
      participant: act.participant,
      x: round2(cx - SEQ_ACTIVATION_W / 2),
      y,
      w: SEQ_ACTIVATION_W,
      h: round2(Math.max(18, bottom - y)),
    });
  }

  return {
    bounds: {
      x: 0,
      y: 0,
      w: round2(totalWidth),
      h: round2(lifelineBottom + SEQ_PAD_Y),
    },
    lifelines,
    messages: messageLayouts,
    fragments: fragmentLayouts,
    activations: activationLayouts,
  };
}

function deriveActivations(
  spec: SequenceSpec
): Array<{ participant: string; fromIndex: number; toIndex: number }> {
  const result: Array<{ participant: string; fromIndex: number; toIndex: number }> = [];
  const openStack = new Map<string, number>();

  spec.messages.forEach((msg, idx) => {
    const kind = msg.kind ?? (msg.from === msg.to ? 'self' : 'sync');
    if (kind === 'sync' && msg.from !== msg.to) {
      if (!openStack.has(msg.to)) {
        openStack.set(msg.to, idx);
      }
    } else if (kind === 'return') {
      const startIdx = openStack.get(msg.from);
      if (startIdx !== undefined) {
        result.push({ participant: msg.from, fromIndex: startIdx, toIndex: idx });
        openStack.delete(msg.from);
      }
    }
  });

  const lastIdx = Math.max(0, spec.messages.length - 1);
  for (const [participant, fromIndex] of openStack.entries()) {
    result.push({ participant, fromIndex, toIndex: lastIdx });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Timeline Layout
// ---------------------------------------------------------------------------

export interface TimelineTaskLayout {
  id: string;
  rowIndex: number;
  startDay: number;
  endDay: number;
  durationDays: number;
  rect: Rect;
  isMilestone: boolean;
  isCritical: boolean;
  lateReason?: string;
}

export interface TimelineLayout {
  minDay: number;
  maxDay: number;
  totalDays: number;
  dayWidth: number;
  labelColWidth: number;
  headerHeight: number;
  rowHeight: number;
  bounds: Rect;
  dayToX: (day: number) => number;
  tasks: Map<string, TimelineTaskLayout>;
  criticalIds: Set<string>;
  lateTasks: Map<string, string>;
}

const MS_PER_DAY = 86_400_000;
const TIMELINE_LABEL_W = 196;
const TIMELINE_HEADER_H = 44;
const TIMELINE_ROW_H = 38;
const TIMELINE_BAR_H = 22;
const TIMELINE_DAY_W = 28;
const TIMELINE_PAD_R = 32;

/** Parses a `YYYY-MM-DD` string into a UTC day index (days since Unix epoch). */
export function parseUtcDay(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (!m) return 0;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  return Math.floor(Date.UTC(year, month, day) / MS_PER_DAY);
}

/** Formats a UTC day index back to `YYYY-MM-DD`. */
export function formatUtcDay(dayIndex: number): string {
  const d = new Date(dayIndex * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Computes timeline date range, bar rects, critical path IDs, and late-task warnings. */
export function layoutTimeline(spec: TimelineSpec): TimelineLayout {
  const parsed = spec.tasks.map((t) => {
    const startDay = parseUtcDay(t.start);
    const rawEnd = parseUtcDay(t.end);
    const endDay = Math.max(startDay, rawEnd);
    const durationDays = t.milestone ? 0 : Math.max(1, endDay - startDay + 1);
    return { task: t, startDay, endDay, durationDays };
  });

  const byId = new Map(parsed.map((p) => [p.task.id, p]));

  // Detect late tasks (task starts strictly before a dependency ends)
  const lateTasks = new Map<string, string>();
  for (const entry of parsed) {
    for (const depId of entry.task.dependsOn ?? []) {
      const dep = byId.get(depId);
      if (!dep) continue;
      if (entry.startDay < dep.endDay) {
        lateTasks.set(entry.task.id, depId);
        break;
      }
    }
  }

  // Critical path: longest total duration path in dependency DAG
  const memo = new Map<string, { total: number; prev: string | null }>();
  const visiting = new Set<string>();

  const longestEndingAt = (id: string): { total: number; prev: string | null } => {
    const cached = memo.get(id);
    if (cached) return cached;
    const entry = byId.get(id);
    if (!entry) return { total: 0, prev: null };
    if (visiting.has(id)) return { total: entry.durationDays, prev: null };

    visiting.add(id);
    let bestPredTotal = 0;
    let bestPred: string | null = null;
    for (const depId of entry.task.dependsOn ?? []) {
      if (!byId.has(depId)) continue;
      const res = longestEndingAt(depId);
      if (res.total > bestPredTotal) {
        bestPredTotal = res.total;
        bestPred = depId;
      }
    }
    visiting.delete(id);

    const computed = { total: bestPredTotal + Math.max(1, entry.durationDays), prev: bestPred };
    memo.set(id, computed);
    return computed;
  };

  let bestEndId: string | null = null;
  let bestEndTotal = -1;
  for (const entry of parsed) {
    const res = longestEndingAt(entry.task.id);
    if (res.total > bestEndTotal) {
      bestEndTotal = res.total;
      bestEndId = entry.task.id;
    }
  }

  const criticalIds = new Set<string>();
  let cursor = bestEndId;
  const guard = new Set<string>();
  while (cursor && !guard.has(cursor)) {
    guard.add(cursor);
    criticalIds.add(cursor);
    cursor = memo.get(cursor)?.prev ?? null;
  }

  let minDay = Infinity;
  let maxDay = -Infinity;
  for (const entry of parsed) {
    minDay = Math.min(minDay, entry.startDay);
    maxDay = Math.max(maxDay, entry.endDay);
  }
  if (!Number.isFinite(minDay) || !Number.isFinite(maxDay)) {
    const today = Math.floor(Date.now() / MS_PER_DAY);
    minDay = today;
    maxDay = today + 7;
  }

  const totalDays = Math.max(1, maxDay - minDay + 1);
  const dayToX = (day: number): number => round2(TIMELINE_LABEL_W + (day - minDay) * TIMELINE_DAY_W);

  const tasks = new Map<string, TimelineTaskLayout>();
  parsed.forEach((entry, idx) => {
    const x = dayToX(entry.startDay);
    const y = round2(TIMELINE_HEADER_H + idx * TIMELINE_ROW_H + (TIMELINE_ROW_H - TIMELINE_BAR_H) / 2);
    const w = entry.task.milestone
      ? TIMELINE_BAR_H
      : round2(Math.max(TIMELINE_DAY_W, entry.durationDays * TIMELINE_DAY_W));
    const lateReason = lateTasks.get(entry.task.id);

    tasks.set(entry.task.id, {
      id: entry.task.id,
      rowIndex: idx,
      startDay: entry.startDay,
      endDay: entry.endDay,
      durationDays: entry.durationDays,
      rect: { x, y, w, h: TIMELINE_BAR_H },
      isMilestone: Boolean(entry.task.milestone),
      isCritical: criticalIds.has(entry.task.id),
      ...(lateReason ? { lateReason } : {}),
    });
  });

  return {
    minDay,
    maxDay,
    totalDays,
    dayWidth: TIMELINE_DAY_W,
    labelColWidth: TIMELINE_LABEL_W,
    headerHeight: TIMELINE_HEADER_H,
    rowHeight: TIMELINE_ROW_H,
    bounds: {
      x: 0,
      y: 0,
      w: round2(TIMELINE_LABEL_W + totalDays * TIMELINE_DAY_W + TIMELINE_PAD_R),
      h: round2(TIMELINE_HEADER_H + Math.max(1, parsed.length) * TIMELINE_ROW_H + 16),
    },
    dayToX,
    tasks,
    criticalIds,
    lateTasks,
  };
}
