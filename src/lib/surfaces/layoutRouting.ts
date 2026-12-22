/**
 * Orthogonal rounded-corner SVG edge routing, port distribution, self-loop routing,
 * and non-overlapping label placement for layered surface graphs.
 */

import type { DiagramDirection } from './types';

export const EDGE_CORNER_RADIUS = 10;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface EdgeRoute {
  id: string;
  d: string;
  points: Point[];
  tip: Point;
  dir: Point;
  labelPos: Point;
  isSelfLoop: boolean;
}

export interface RoutableEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

type Side = 'left' | 'right' | 'top' | 'bottom';

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Builds an orthogonal SVG path string with quadratic Bezier rounded turns. */
export function buildRoundedOrthoPath(points: Point[], radius: number = EDGE_CORNER_RADIUS): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${round2(points[0]!.x)} ${round2(points[0]!.y)}`;

  const clean: Point[] = [];
  for (const pt of points) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.5) {
      clean.push(pt);
    }
  }
  const simplified: Point[] = [];
  for (let i = 0; i < clean.length; i++) {
    const prev = simplified[simplified.length - 1];
    const curr = clean[i]!;
    const next = clean[i + 1];
    if (prev && next) {
      const sameX = Math.abs(prev.x - curr.x) < 0.5 && Math.abs(curr.x - next.x) < 0.5;
      const sameY = Math.abs(prev.y - curr.y) < 0.5 && Math.abs(curr.y - next.y) < 0.5;
      if (sameX || sameY) continue;
    }
    simplified.push(curr);
  }

  if (simplified.length <= 2) {
    const a = simplified[0]!;
    const b = simplified[simplified.length - 1]!;
    return `M ${round2(a.x)} ${round2(a.y)} L ${round2(b.x)} ${round2(b.y)}`;
  }

  const cmds: string[] = [`M ${round2(simplified[0]!.x)} ${round2(simplified[0]!.y)}`];
  for (let i = 1; i < simplified.length - 1; i++) {
    const p0 = simplified[i - 1]!;
    const p1 = simplified[i]!;
    const p2 = simplified[i + 1]!;
    const dx1 = p1.x - p0.x;
    const dy1 = p1.y - p0.y;
    const dx2 = p2.x - p1.x;
    const dy2 = p2.y - p1.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const r = Math.min(radius, len1 / 2, len2 / 2);

    if (r <= 0.5) {
      cmds.push(`L ${round2(p1.x)} ${round2(p1.y)}`);
      continue;
    }

    const inX = p1.x - (dx1 / len1) * r;
    const inY = p1.y - (dy1 / len1) * r;
    const outX = p1.x + (dx2 / len2) * r;
    const outY = p1.y + (dy2 / len2) * r;
    cmds.push(`L ${round2(inX)} ${round2(inY)}`);
    cmds.push(`Q ${round2(p1.x)} ${round2(p1.y)} ${round2(outX)} ${round2(outY)}`);
  }

  const last = simplified[simplified.length - 1]!;
  cmds.push(`L ${round2(last.x)} ${round2(last.y)}`);
  return cmds.join(' ');
}

function chooseSides(src: Rect, dst: Rect, direction: DiagramDirection): { outSide: Side; inSide: Side } {
  const scx = src.x + src.w / 2;
  const scy = src.y + src.h / 2;
  const dcx = dst.x + dst.w / 2;
  const dcy = dst.y + dst.h / 2;
  const dx = dcx - scx;
  const dy = dcy - scy;

  if (direction === 'LR') {
    if (Math.abs(dx) >= Math.abs(dy) * 0.55) {
      return dx >= 0 ? { outSide: 'right', inSide: 'left' } : { outSide: 'left', inSide: 'right' };
    }
    return dy >= 0 ? { outSide: 'bottom', inSide: 'top' } : { outSide: 'top', inSide: 'bottom' };
  }
  if (Math.abs(dy) >= Math.abs(dx) * 0.55) {
    return dy >= 0 ? { outSide: 'bottom', inSide: 'top' } : { outSide: 'top', inSide: 'bottom' };
  }
  return dx >= 0 ? { outSide: 'right', inSide: 'left' } : { outSide: 'left', inSide: 'right' };
}

function sidePoint(rect: Rect, side: Side, frac: number): Point {
  const t = Math.max(0.18, Math.min(0.82, frac));
  switch (side) {
    case 'left':
      return { x: rect.x, y: rect.y + rect.h * t };
    case 'right':
      return { x: rect.x + rect.w, y: rect.y + rect.h * t };
    case 'top':
      return { x: rect.x + rect.w * t, y: rect.y };
    case 'bottom':
      return { x: rect.x + rect.w * t, y: rect.y + rect.h };
  }
}

function sideNormal(side: Side): Point {
  switch (side) {
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
    case 'top':
      return { x: 0, y: -1 };
    case 'bottom':
      return { x: 0, y: 1 };
  }
}

function routeOrthogonal(
  start: Point,
  end: Point,
  outSide: Side,
  inSide: Side,
  laneOffset: number = 0
): Point[] {
  const stub = 22;
  const nOut = sideNormal(outSide);
  const nIn = sideNormal(inSide);
  const p1: Point = { x: start.x + nOut.x * stub, y: start.y + nOut.y * stub };
  const p2: Point = { x: end.x + nIn.x * stub, y: end.y + nIn.y * stub };

  const horizOut = outSide === 'left' || outSide === 'right';
  const horizIn = inSide === 'left' || inSide === 'right';

  if (horizOut && horizIn) {
    const forward =
      (outSide === 'right' && inSide === 'left' && p1.x <= p2.x) ||
      (outSide === 'left' && inSide === 'right' && p1.x >= p2.x);
    if (forward) {
      const minX = Math.min(p1.x, p2.x);
      const maxX = Math.max(p1.x, p2.x);
      const midX = Math.max(minX, Math.min(maxX, (p1.x + p2.x) / 2 + laneOffset));
      return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
    }
    const midY = (start.y + end.y) / 2 + (Math.abs(start.y - end.y) < 12 ? -44 : 0) + laneOffset;
    return [start, p1, { x: p1.x, y: midY }, { x: p2.x, y: midY }, p2, end];
  }

  if (!horizOut && !horizIn) {
    const forward =
      (outSide === 'bottom' && inSide === 'top' && p1.y <= p2.y) ||
      (outSide === 'top' && inSide === 'bottom' && p1.y >= p2.y);
    if (forward) {
      const minY = Math.min(p1.y, p2.y);
      const maxY = Math.max(p1.y, p2.y);
      const midY = Math.max(minY, Math.min(maxY, (p1.y + p2.y) / 2 + laneOffset));
      return [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
    }
    const midX = (start.x + end.x) / 2 + (Math.abs(start.x - end.x) < 12 ? 44 : 0) + laneOffset;
    return [start, p1, { x: midX, y: p1.y }, { x: midX, y: p2.y }, p2, end];
  }

  if (horizOut) {
    return [start, p1, { x: p2.x, y: p1.y }, p2, end];
  }
  return [start, p1, { x: p1.x, y: p2.y }, p2, end];
}

function computeLabelPosition(points: Point[], placedLabels: Rect[]): Point {
  let bestMid: Point = points[0] ?? { x: 0, y: 0 };
  let bestLen = -1;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      bestMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }

  const labelW = 104;
  const labelH = 22;
  const candidate = { ...bestMid };
  for (let attempt = 0; attempt < 8; attempt++) {
    const box: Rect = {
      x: candidate.x - labelW / 2,
      y: candidate.y - labelH / 2,
      w: labelW,
      h: labelH,
    };
    const collides = placedLabels.some(
      (r) =>
        box.x < r.x + r.w &&
        box.x + box.w > r.x &&
        box.y < r.y + r.h &&
        box.y + box.h > r.y
    );
    if (!collides) {
      placedLabels.push(box);
      return { x: round2(candidate.x), y: round2(candidate.y) };
    }
    candidate.y += attempt % 2 === 0 ? 24 : -24 * (Math.floor(attempt / 2) + 1);
  }
  placedLabels.push({
    x: candidate.x - labelW / 2,
    y: candidate.y - labelH / 2,
    w: labelW,
    h: labelH,
  });
  return { x: round2(candidate.x), y: round2(candidate.y) };
}

/** Routes all edges (including distributed side ports and self-loops) for positioned nodes. */
export function routeLayeredEdges(
  edges: readonly RoutableEdge[],
  nodeRects: ReadonlyMap<string, Rect>,
  direction: DiagramDirection
): Map<string, EdgeRoute> {
  interface PendingEdge {
    edge: RoutableEdge;
    outSide: Side;
    inSide: Side;
    src: Rect;
    dst: Rect;
  }

  const pendingEdges: PendingEdge[] = [];
  const sideBuckets = new Map<string, Array<{ edgeId: string; isOut: boolean; sortKey: number }>>();

  const addBucket = (nodeId: string, side: Side, edgeId: string, isOut: boolean, sortKey: number) => {
    const key = `${nodeId}:${side}`;
    let list = sideBuckets.get(key);
    if (!list) {
      list = [];
      sideBuckets.set(key, list);
    }
    list.push({ edgeId, isOut, sortKey });
  };

  for (const edge of edges) {
    const src = nodeRects.get(edge.from);
    const dst = nodeRects.get(edge.to);
    if (!src || !dst || edge.from === edge.to) continue;
    const { outSide, inSide } = chooseSides(src, dst, direction);
    pendingEdges.push({ edge, outSide, inSide, src, dst });

    const outHoriz = outSide === 'left' || outSide === 'right';
    const inHoriz = inSide === 'left' || inSide === 'right';
    addBucket(edge.from, outSide, edge.id, true, outHoriz ? dst.y + dst.h / 2 : dst.x + dst.w / 2);
    addBucket(edge.to, inSide, edge.id, false, inHoriz ? src.y + src.h / 2 : src.x + src.w / 2);
  }

  const portFrac = new Map<string, number>();
  const outLaneOffset = new Map<string, number>();
  for (const [bucketKey, items] of sideBuckets.entries()) {
    items.sort((a, b) => a.sortKey - b.sortKey);
    const n = items.length;
    items.forEach((item, idx) => {
      const frac = n === 1 ? 0.5 : 0.2 + (0.6 * idx) / (n - 1);
      portFrac.set(`${bucketKey}:${item.edgeId}:${item.isOut ? 'o' : 'i'}`, frac);
      if (item.isOut && n > 1) {
        outLaneOffset.set(item.edgeId, (idx - (n - 1) / 2) * 14);
      }
    });
  }

  const edgeRoutes = new Map<string, EdgeRoute>();
  const placedLabels: Rect[] = [];

  for (const edge of edges) {
    if (edge.from !== edge.to) continue;
    const rect = nodeRects.get(edge.from);
    if (!rect) continue;
    const start: Point = { x: rect.x + rect.w, y: rect.y + rect.h * 0.35 };
    const end: Point = { x: rect.x + rect.w * 0.65, y: rect.y };
    const loopPts: Point[] = [
      start,
      { x: rect.x + rect.w + 30, y: start.y },
      { x: rect.x + rect.w + 30, y: rect.y - 30 },
      { x: end.x, y: rect.y - 30 },
      end,
    ];
    const d = buildRoundedOrthoPath(loopPts, EDGE_CORNER_RADIUS);
    const labelPos = computeLabelPosition([loopPts[1]!, loopPts[2]!, loopPts[3]!], placedLabels);
    edgeRoutes.set(edge.id, {
      id: edge.id,
      d,
      points: loopPts,
      tip: end,
      dir: { x: 0, y: 1 },
      labelPos,
      isSelfLoop: true,
    });
  }

  for (const item of pendingEdges) {
    const { edge, outSide, inSide, src, dst } = item;
    const outF = portFrac.get(`${edge.from}:${outSide}:${edge.id}:o`) ?? 0.5;
    const inF = portFrac.get(`${edge.to}:${inSide}:${edge.id}:i`) ?? 0.5;
    const start = sidePoint(src, outSide, outF);
    const end = sidePoint(dst, inSide, inF);
    const pts = routeOrthogonal(start, end, outSide, inSide, outLaneOffset.get(edge.id) ?? 0);
    const d = buildRoundedOrthoPath(pts, EDGE_CORNER_RADIUS);
    const tip = pts[pts.length - 1]!;
    const prev = pts[pts.length - 2] ?? start;
    const dx = tip.x - prev.x;
    const dy = tip.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const dir: Point = { x: round2(dx / len), y: round2(dy / len) };
    const labelPos = computeLabelPosition(pts, placedLabels);
    edgeRoutes.set(edge.id, {
      id: edge.id,
      d,
      points: pts,
      tip,
      dir,
      labelPos,
      isSelfLoop: false,
    });
  }

  return edgeRoutes;
}
