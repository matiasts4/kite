/**
 * Pure deterministic Sugiyama-style layered auto-layout engine
 * for `DiagramSpec` and `StateSpec` with orthogonal rounded-corner SVG edge routing.
 */

import {
  buildRoundedOrthoPath,
  EDGE_CORNER_RADIUS,
  round2,
  routeLayeredEdges,
  type EdgeRoute,
  type Point,
  type Rect,
  type RoutableEdge,
} from './layoutRouting';
import type { DiagramDirection, DiagramSpec, StateSpec } from './types';

export { buildRoundedOrthoPath, EDGE_CORNER_RADIUS, type EdgeRoute, type Point, type Rect };

export interface LayoutSizing {
  nodeW: number;
  nodeH: number;
  rankGap: number;
  nodeGap: number;
  groupPad: number;
  groupHeader: number;
  groupGap: number;
}

export const DIAGRAM_SIZING: LayoutSizing = {
  nodeW: 212,
  nodeH: 92,
  rankGap: 124,
  nodeGap: 32,
  groupPad: 20,
  groupHeader: 28,
  groupGap: 40,
};

export const STATE_SIZING: LayoutSizing = {
  nodeW: 196,
  nodeH: 66,
  rankGap: 98,
  nodeGap: 28,
  groupPad: 18,
  groupHeader: 26,
  groupGap: 36,
};

export interface GraphLayout {
  bounds: Rect;
  nodes: Map<string, Rect>;
  groups: Map<string, Rect>;
  edges: Map<string, EdgeRoute>;
}

interface GraphNodeInput {
  id: string;
  group?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

interface GraphInput {
  direction: DiagramDirection;
  nodes: GraphNodeInput[];
  edges: RoutableEdge[];
  groupOrder: string[];
  sizing: LayoutSizing;
}

const UNGROUPED_BAND = '__ungrouped__';
const CANVAS_PAD = 32;

/** Breaks cycles via DFS by reversing back-edges for ranking purposes only. */
function buildAcyclicEdges(
  nodeIds: string[],
  edges: RoutableEdge[]
): Array<{ from: string; to: string }> {
  const nodeSet = new Set(nodeIds);
  const outAdj = new Map<string, string[]>();
  for (const id of nodeIds) outAdj.set(id, []);
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!nodeSet.has(e.from) || !nodeSet.has(e.to)) continue;
    outAdj.get(e.from)!.push(e.to);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const backEdges = new Set<string>();

  const dfs = (u: string): void => {
    state.set(u, 1);
    for (const v of outAdj.get(u) ?? []) {
      const s = state.get(v) ?? 0;
      if (s === 1) {
        backEdges.add(`${u}\0${v}`);
      } else if (s === 0) {
        dfs(v);
      }
    }
    state.set(u, 2);
  };

  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }

  const dagEdges: Array<{ from: string; to: string }> = [];
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!nodeSet.has(e.from) || !nodeSet.has(e.to)) continue;
    if (backEdges.has(`${e.from}\0${e.to}`)) {
      dagEdges.push({ from: e.to, to: e.from });
    } else {
      dagEdges.push({ from: e.from, to: e.to });
    }
  }
  return dagEdges;
}

/** Assigns longest-path ranks on the cycle-broken DAG. */
function assignRanks(
  nodeIds: string[],
  dagEdges: Array<{ from: string; to: string }>
): Map<string, number> {
  const inDegree = new Map<string, number>();
  const outAdj = new Map<string, string[]>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    outAdj.set(id, []);
  }
  for (const e of dagEdges) {
    outAdj.get(e.from)!.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const id of nodeIds) {
    if ((inDegree.get(id) ?? 0) === 0) queue.push(id);
  }

  const topo: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++]!;
    topo.push(u);
    for (const v of outAdj.get(u) ?? []) {
      const nextDeg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }
  for (const id of nodeIds) {
    if (!topo.includes(id)) topo.push(id);
  }

  const rank = new Map<string, number>();
  for (const id of nodeIds) rank.set(id, 0);
  for (const u of topo) {
    const ru = rank.get(u) ?? 0;
    for (const v of outAdj.get(u) ?? []) {
      if ((rank.get(v) ?? 0) < ru + 1) rank.set(v, ru + 1);
    }
  }
  return rank;
}

function countCrossingsBetween(
  layerA: string[],
  layerB: string[],
  edges: Array<{ from: string; to: string }>
): number {
  const posA = new Map<string, number>();
  const posB = new Map<string, number>();
  layerA.forEach((id, i) => posA.set(id, i));
  layerB.forEach((id, i) => posB.set(id, i));

  const pairs: Array<[number, number]> = [];
  for (const e of edges) {
    const a = posA.get(e.from);
    const b = posB.get(e.to);
    if (a !== undefined && b !== undefined) pairs.push([a, b]);
  }

  let crossings = 0;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const [a1, b1] = pairs[i]!;
      const [a2, b2] = pairs[j]!;
      if ((a1 < a2 && b1 > b2) || (a1 > a2 && b1 < b2)) crossings += 1;
    }
  }
  return crossings;
}

/** Orders nodes within each rank inside a single band using barycenter + adjacent transpositions. */
function orderBandLayers(
  bandNodes: string[],
  ranks: Map<string, number>,
  dagEdges: Array<{ from: string; to: string }>
): Map<number, string[]> {
  const layers = new Map<number, string[]>();
  const bandSet = new Set(bandNodes);
  const rankValues: number[] = [];

  for (const id of bandNodes) {
    const r = ranks.get(id) ?? 0;
    let arr = layers.get(r);
    if (!arr) {
      arr = [];
      layers.set(r, arr);
      rankValues.push(r);
    }
    arr.push(id);
  }
  rankValues.sort((a, b) => a - b);

  const localEdges = dagEdges.filter((e) => bandSet.has(e.from) && bandSet.has(e.to));
  const preds = new Map<string, string[]>();
  const succs = new Map<string, string[]>();
  for (const id of bandNodes) {
    preds.set(id, []);
    succs.set(id, []);
  }
  for (const e of localEdges) {
    succs.get(e.from)!.push(e.to);
    preds.get(e.to)!.push(e.from);
  }

  for (let pass = 0; pass < 4; pass++) {
    for (let i = 1; i < rankValues.length; i++) {
      const prevLayer = layers.get(rankValues[i - 1]!)!;
      const currLayer = layers.get(rankValues[i]!)!;
      const prevPos = new Map<string, number>();
      prevLayer.forEach((id, idx) => prevPos.set(id, idx));
      currLayer.sort((a, b) => {
        const score = (id: string, fallback: number): number => {
          const ps = (preds.get(id) ?? []).filter((p) => prevPos.has(p));
          if (ps.length === 0) return fallback;
          return ps.reduce((sum, p) => sum + (prevPos.get(p) ?? 0), 0) / ps.length;
        };
        return score(a, currLayer.indexOf(a)) - score(b, currLayer.indexOf(b));
      });
    }
    for (let i = rankValues.length - 2; i >= 0; i--) {
      const nextLayer = layers.get(rankValues[i + 1]!)!;
      const currLayer = layers.get(rankValues[i]!)!;
      const nextPos = new Map<string, number>();
      nextLayer.forEach((id, idx) => nextPos.set(id, idx));
      currLayer.sort((a, b) => {
        const score = (id: string, fallback: number): number => {
          const ss = (succs.get(id) ?? []).filter((s) => nextPos.has(s));
          if (ss.length === 0) return fallback;
          return ss.reduce((sum, s) => sum + (nextPos.get(s) ?? 0), 0) / ss.length;
        };
        return score(a, currLayer.indexOf(a)) - score(b, currLayer.indexOf(b));
      });
    }
  }

  for (let i = 1; i < rankValues.length; i++) {
    const prevLayer = layers.get(rankValues[i - 1]!)!;
    const currLayer = layers.get(rankValues[i]!)!;
    let improved = true;
    let guard = 0;
    while (improved && guard < 8) {
      improved = false;
      guard += 1;
      for (let j = 0; j < currLayer.length - 1; j++) {
        const before = countCrossingsBetween(prevLayer, currLayer, localEdges);
        const tmp = currLayer[j]!;
        currLayer[j] = currLayer[j + 1]!;
        currLayer[j + 1] = tmp;
        const after = countCrossingsBetween(prevLayer, currLayer, localEdges);
        if (after < before) {
          improved = true;
        } else {
          currLayer[j + 1] = currLayer[j]!;
          currLayer[j] = tmp;
        }
      }
    }
  }

  return layers;
}

function layoutLayeredGraph(input: GraphInput): GraphLayout {
  const { direction, nodes, edges, groupOrder, sizing } = input;
  const nodeMap = new Map<string, GraphNodeInput>();
  for (const n of nodes) nodeMap.set(n.id, n);

  const nodeIds = nodes.map((n) => n.id);
  const dagEdges = buildAcyclicEdges(nodeIds, edges);
  const ranks = assignRanks(nodeIds, dagEdges);

  const bandMap = new Map<string, string[]>();
  const bandKeys: string[] = [];
  const registerBand = (key: string): string[] => {
    let arr = bandMap.get(key);
    if (!arr) {
      arr = [];
      bandMap.set(key, arr);
      bandKeys.push(key);
    }
    return arr;
  };

  for (const gId of groupOrder) registerBand(gId);
  for (const n of nodes) {
    const key = n.group && n.group.trim() ? n.group.trim() : UNGROUPED_BAND;
    registerBand(key).push(n.id);
  }

  const activeBands = bandKeys.filter((k) => (bandMap.get(k)?.length ?? 0) > 0);
  const nodeRects = new Map<string, Rect>();

  let crossCursor = CANVAS_PAD;
  const primaryStep =
    direction === 'LR' ? sizing.nodeW + sizing.rankGap : sizing.nodeH + sizing.rankGap;
  const crossStep =
    direction === 'LR' ? sizing.nodeH + sizing.nodeGap : sizing.nodeW + sizing.nodeGap;

  for (const bandKey of activeBands) {
    const bandNodes = bandMap.get(bandKey)!;
    const isGroup = bandKey !== UNGROUPED_BAND;
    const layers = orderBandLayers(bandNodes, ranks, dagEdges);
    const maxSlotsInBand = Math.max(1, ...Array.from(layers.values()).map((arr) => arr.length));

    const headerOffset = isGroup ? sizing.groupHeader + sizing.groupPad : 0;
    const sidePad = isGroup ? sizing.groupPad : 0;

    if (direction === 'LR') {
      const bandTop = crossCursor + headerOffset;
      for (const [r, layerIds] of layers.entries()) {
        const colHeight = layerIds.length * sizing.nodeH + (layerIds.length - 1) * sizing.nodeGap;
        const maxBandHeight =
          maxSlotsInBand * sizing.nodeH + (maxSlotsInBand - 1) * sizing.nodeGap;
        const offsetY = (maxBandHeight - colHeight) / 2;
        layerIds.forEach((id, slot) => {
          const n = nodeMap.get(id)!;
          const w = n.w ?? sizing.nodeW;
          const h = n.h ?? sizing.nodeH;
          const hasPinned =
            typeof n.x === 'number' &&
            Number.isFinite(n.x) &&
            typeof n.y === 'number' &&
            Number.isFinite(n.y);
          nodeRects.set(id, {
            x: round2(hasPinned ? n.x! : CANVAS_PAD + sidePad + r * primaryStep),
            y: round2(hasPinned ? n.y! : bandTop + offsetY + slot * crossStep),
            w,
            h,
          });
        });
      }
      const bandSpan =
        headerOffset +
        maxSlotsInBand * sizing.nodeH +
        (maxSlotsInBand - 1) * sizing.nodeGap +
        sidePad;
      crossCursor += bandSpan + sizing.groupGap;
    } else {
      const bandLeft = crossCursor + sidePad;
      for (const [r, layerIds] of layers.entries()) {
        const rowWidth = layerIds.length * sizing.nodeW + (layerIds.length - 1) * sizing.nodeGap;
        const maxBandWidth =
          maxSlotsInBand * sizing.nodeW + (maxSlotsInBand - 1) * sizing.nodeGap;
        const offsetX = (maxBandWidth - rowWidth) / 2;
        layerIds.forEach((id, slot) => {
          const n = nodeMap.get(id)!;
          const w = n.w ?? sizing.nodeW;
          const h = n.h ?? sizing.nodeH;
          const hasPinned =
            typeof n.x === 'number' &&
            Number.isFinite(n.x) &&
            typeof n.y === 'number' &&
            Number.isFinite(n.y);
          nodeRects.set(id, {
            x: round2(hasPinned ? n.x! : bandLeft + offsetX + slot * crossStep),
            y: round2(hasPinned ? n.y! : CANVAS_PAD + headerOffset + r * primaryStep),
            w,
            h,
          });
        });
      }
      const bandSpan =
        sidePad * 2 +
        maxSlotsInBand * sizing.nodeW +
        (maxSlotsInBand - 1) * sizing.nodeGap;
      crossCursor += bandSpan + sizing.groupGap;
    }
  }

  const groupRects = new Map<string, Rect>();
  for (const bandKey of activeBands) {
    if (bandKey === UNGROUPED_BAND) continue;
    const members = bandMap.get(bandKey) ?? [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of members) {
      const r = nodeRects.get(id);
      if (!r) continue;
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.w);
      maxY = Math.max(maxY, r.y + r.h);
    }
    if (Number.isFinite(minX)) {
      groupRects.set(bandKey, {
        x: round2(minX - sizing.groupPad),
        y: round2(minY - sizing.groupPad - sizing.groupHeader),
        w: round2(maxX - minX + sizing.groupPad * 2),
        h: round2(maxY - minY + sizing.groupPad * 2 + sizing.groupHeader),
      });
    }
  }

  const edgeRoutes = routeLayeredEdges(edges, nodeRects, direction);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expandRect = (r: Rect) => {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  };
  for (const r of nodeRects.values()) expandRect(r);
  for (const r of groupRects.values()) expandRect(r);
  for (const e of edgeRoutes.values()) {
    for (const p of e.points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }

  const bounds: Rect = Number.isFinite(minX)
    ? {
        x: round2(minX - CANVAS_PAD),
        y: round2(minY - CANVAS_PAD),
        w: round2(maxX - minX + CANVAS_PAD * 2),
        h: round2(maxY - minY + CANVAS_PAD * 2),
      }
    : { x: 0, y: 0, w: 400, h: 240 };

  return { bounds, nodes: nodeRects, groups: groupRects, edges: edgeRoutes };
}

/** Deterministic Sugiyama-style layered auto-layout for `DiagramSpec`. */
export function layoutDiagram(spec: DiagramSpec): GraphLayout {
  return layoutLayeredGraph({
    direction: spec.direction ?? 'LR',
    nodes: spec.nodes.map((n) => ({
      id: n.id,
      group: n.group,
      x: n.x,
      y: n.y,
    })),
    edges: spec.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      label: e.label,
    })),
    groupOrder: (spec.groups ?? []).map((g) => g.id),
    sizing: DIAGRAM_SIZING,
  });
}

/** Deterministic Sugiyama-style layered auto-layout for `StateSpec`. */
export function layoutState(spec: StateSpec): GraphLayout {
  return layoutLayeredGraph({
    direction: spec.direction ?? 'LR',
    nodes: spec.states.map((s) => ({
      id: s.id,
      group: s.group,
      x: s.x,
      y: s.y,
      w: s.kind === 'initial' || s.kind === 'final' ? 44 : s.kind === 'choice' ? 56 : STATE_SIZING.nodeW,
      h: s.kind === 'initial' || s.kind === 'final' ? 44 : s.kind === 'choice' ? 56 : STATE_SIZING.nodeH,
    })),
    edges: spec.transitions.map((t) => ({
      id: t.id,
      from: t.from,
      to: t.to,
      label: t.event,
    })),
    groupOrder: (spec.groups ?? []).map((g) => g.id),
    sizing: STATE_SIZING,
  });
}
