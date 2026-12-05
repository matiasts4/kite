import type { ShowFlowDirection, ShowFlowNodeShape, ShowNodeStatus } from './types';

export type DiagramDirection = ShowFlowDirection;
export type DiagramNodeShape = ShowFlowNodeShape;
export type DiagramNodeStatus = ShowNodeStatus;

export interface DiagramNode {
  id: string;
  label: string;
  title: string;
  subtitle?: string;
  shape: DiagramNodeShape;
  status: DiagramNodeStatus;
  group?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  style?: 'solid' | 'dashed';
}

export interface DiagramGraph {
  title?: string;
  direction: DiagramDirection;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

export interface LaidOutNode extends DiagramNode {
  layer: number;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}

export interface LaidOutEdge extends DiagramEdge {
  id: string;
  path: string;
  labelX: number;
  labelY: number;
  endX: number;
  endY: number;
  angleDeg: number;
  isBackEdge: boolean;
}

export interface LaidOutGraph {
  title?: string;
  direction: DiagramDirection;
  width: number;
  height: number;
  minX: number;
  minY: number;
  nodes: LaidOutNode[];
  edges: LaidOutEdge[];
}

function estimateNodeDimensions(node: DiagramNode): { width: number; height: number } {
  const titleWidth = node.title.length * 7.6;
  const subWidth = (node.subtitle?.length ?? 0) * 6.4;
  const textWidth = Math.max(titleWidth, subWidth);
  const padX = node.shape === 'decision' ? 58 : 38;
  const minW = node.shape === 'decision' ? 142 : 128;
  const maxW = node.shape === 'decision' ? 300 : 280;
  const width = Math.round(Math.max(minW, Math.min(maxW, textWidth + padX)));
  const height =
    node.shape === 'decision'
      ? node.subtitle
        ? 78
        : 64
      : node.subtitle
        ? 60
        : 44;
  return { width, height };
}

function portPoint(
  node: LaidOutNode,
  side: 'top' | 'bottom' | 'left' | 'right'
): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: node.cx, y: node.y };
    case 'bottom':
      return { x: node.cx, y: node.y + node.height };
    case 'left':
      return { x: node.x, y: node.cy };
    case 'right':
      return { x: node.x + node.width, y: node.cy };
  }
}

/**
 * Computes a cycle-safe layered DAG layout with barycenter crossing reduction
 * and smooth cubic-Bezier SVG edge paths.
 */
export function layoutDiagramGraph(graph: DiagramGraph): LaidOutGraph {
  const direction = graph.direction ?? 'TD';
  if (!graph.nodes || graph.nodes.length === 0) {
    return {
      title: graph.title,
      direction,
      width: 0,
      height: 0,
      minX: 0,
      minY: 0,
      nodes: [],
      edges: [],
    };
  }

  const nodeIds = graph.nodes.map((n) => n.id);
  const nodeIndex = new Map<string, number>(nodeIds.map((id, i) => [id, i]));
  const inDegree = new Map<string, number>(nodeIds.map((id) => [id, 0]));

  const validEdges = (graph.edges ?? []).filter(
    (e) => nodeIndex.has(e.from) && nodeIndex.has(e.to)
  );
  for (const edge of validEdges) {
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  // DFS cycle detection: mark back-edges so layering remains cycle-safe
  const state = new Map<string, 0 | 1 | 2>();
  const backEdgeSet = new Set<number>();
  const roots = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  const visitOrder = [...roots, ...nodeIds.filter((id) => !roots.includes(id))];

  const dfs = (u: string) => {
    state.set(u, 1);
    validEdges.forEach((edge, idx) => {
      if (edge.from !== u) return;
      const v = edge.to;
      const vState = state.get(v) ?? 0;
      if (vState === 1) {
        backEdgeSet.add(idx);
      } else if (vState === 0) {
        dfs(v);
      }
    });
    state.set(u, 2);
  };

  for (const id of visitOrder) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }

  // Longest-path layer assignment on DAG edges
  const dagIn = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const dagOut = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  validEdges.forEach((edge, idx) => {
    if (backEdgeSet.has(idx) || edge.from === edge.to) return;
    dagOut.get(edge.from)!.push(edge.to);
    dagIn.set(edge.to, (dagIn.get(edge.to) ?? 0) + 1);
  });

  const layerOf = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  const queue = nodeIds.filter((id) => (dagIn.get(id) ?? 0) === 0);
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const uLayer = layerOf.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      layerOf.set(v, Math.max(layerOf.get(v) ?? 0, uLayer + 1));
      const nextIn = (dagIn.get(v) ?? 1) - 1;
      dagIn.set(v, nextIn);
      if (nextIn === 0) queue.push(v);
    }
  }

  const maxLayer = Math.max(0, ...Array.from(layerOf.values()));
  const layers: DiagramNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of graph.nodes) {
    layers[layerOf.get(node.id) ?? 0].push(node);
  }

  // Barycenter crossing reduction (4 passes)
  const orderOf = new Map<string, number>();
  const refreshOrder = () => {
    layers.forEach((layer) => layer.forEach((n, idx) => orderOf.set(n.id, idx)));
  };
  refreshOrder();

  const dagParents = new Map<string, string[]>(nodeIds.map((id) => [id, []]));
  validEdges.forEach((edge, idx) => {
    if (!backEdgeSet.has(idx) && edge.from !== edge.to) {
      dagParents.get(edge.to)!.push(edge.from);
    }
  });

  for (let pass = 0; pass < 4; pass += 1) {
    for (let l = 1; l < layers.length; l += 1) {
      layers[l].sort((a, b) => {
        const pa = dagParents.get(a.id) ?? [];
        const pb = dagParents.get(b.id) ?? [];
        const ba =
          pa.length > 0
            ? pa.reduce((s, p) => s + (orderOf.get(p) ?? 0), 0) / pa.length
            : orderOf.get(a.id) ?? 0;
        const bb =
          pb.length > 0
            ? pb.reduce((s, p) => s + (orderOf.get(p) ?? 0), 0) / pb.length
            : orderOf.get(b.id) ?? 0;
        return ba !== bb ? ba - bb : (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
      });
      refreshOrder();
    }
    for (let l = layers.length - 2; l >= 0; l -= 1) {
      layers[l].sort((a, b) => {
        const ca = dagOut.get(a.id) ?? [];
        const cb = dagOut.get(b.id) ?? [];
        const ba =
          ca.length > 0
            ? ca.reduce((s, c) => s + (orderOf.get(c) ?? 0), 0) / ca.length
            : orderOf.get(a.id) ?? 0;
        const bb =
          cb.length > 0
            ? cb.reduce((s, c) => s + (orderOf.get(c) ?? 0), 0) / cb.length
            : orderOf.get(b.id) ?? 0;
        return ba !== bb ? ba - bb : (nodeIndex.get(a.id) ?? 0) - (nodeIndex.get(b.id) ?? 0);
      });
      refreshOrder();
    }
  }

  const isHorizontal = direction === 'LR' || direction === 'RL';
  const isReversed = direction === 'RL';
  const padding = 28;
  const layerGap = isHorizontal ? 68 : 58;
  const siblingGap = isHorizontal ? 26 : 30;

  const dims = new Map<string, { width: number; height: number }>();
  for (const node of graph.nodes) {
    dims.set(node.id, estimateNodeDimensions(node));
  }

  const layerPrimarySize = layers.map((layer) =>
    layer.reduce((m, n) => {
      const d = dims.get(n.id)!;
      return Math.max(m, isHorizontal ? d.width : d.height);
    }, 0)
  );

  const layerSecondarySpan = layers.map((layer) => {
    if (layer.length === 0) return 0;
    const total = layer.reduce((sum, n) => {
      const d = dims.get(n.id)!;
      return sum + (isHorizontal ? d.height : d.width);
    }, 0);
    return total + Math.max(0, layer.length - 1) * siblingGap;
  });
  const maxSecondarySpan = Math.max(0, ...layerSecondarySpan);

  const laidOutNodes: LaidOutNode[] = [];
  const laidOutMap = new Map<string, LaidOutNode>();

  let primaryCursor = padding;
  const layerOffsets: number[] = [];
  for (let l = 0; l < layers.length; l += 1) {
    layerOffsets.push(primaryCursor);
    primaryCursor += layerPrimarySize[l] + (l < layers.length - 1 ? layerGap : 0);
  }
  const totalPrimaryEnd = primaryCursor;

  for (let l = 0; l < layers.length; l += 1) {
    const layer = layers[l];
    const span = layerSecondarySpan[l];
    let secondaryCursor = padding + (maxSecondarySpan - span) / 2;

    layer.forEach((node, order) => {
      const d = dims.get(node.id)!;
      let x: number;
      let y: number;
      if (isHorizontal) {
        const rawX = layerOffsets[l] + (layerPrimarySize[l] - d.width) / 2;
        x = isReversed ? padding + totalPrimaryEnd - rawX - d.width : rawX;
        y = secondaryCursor;
        secondaryCursor += d.height + siblingGap;
      } else {
        x = secondaryCursor;
        y = layerOffsets[l] + (layerPrimarySize[l] - d.height) / 2;
        secondaryCursor += d.width + siblingGap;
      }
      const placed: LaidOutNode = {
        ...node,
        layer: l,
        order,
        x: Math.round(x),
        y: Math.round(y),
        width: d.width,
        height: d.height,
        cx: Math.round(x + d.width / 2),
        cy: Math.round(y + d.height / 2),
      };
      laidOutNodes.push(placed);
      laidOutMap.set(placed.id, placed);
    });
  }

  const laidOutEdges: LaidOutEdge[] = validEdges.map((edge, idx) => {
    const src = laidOutMap.get(edge.from)!;
    const dst = laidOutMap.get(edge.to)!;
    const isBackEdge = backEdgeSet.has(idx) || src.layer >= dst.layer;

    let path: string;
    let endX: number;
    let endY: number;
    let angleDeg: number;
    let labelX: number;
    let labelY: number;

    if (edge.from === edge.to) {
      const sx = src.x + src.width;
      const sy = src.cy - 8;
      endX = src.x + src.width;
      endY = src.cy + 10;
      const loopX = sx + 44;
      path = `M ${sx} ${sy} C ${loopX} ${sy - 26}, ${loopX} ${endY + 26}, ${endX} ${endY}`;
      labelX = loopX - 6;
      labelY = src.cy;
      angleDeg = 180;
    } else if (isBackEdge) {
      const startSide = isHorizontal ? 'top' : 'right';
      const endSide = isHorizontal ? 'top' : 'right';
      const p1 = portPoint(src, startSide);
      const p2 = portPoint(dst, endSide);
      const bow = 48;
      if (isHorizontal) {
        const cy = Math.min(p1.y, p2.y) - bow;
        path = `M ${p1.x} ${p1.y} C ${p1.x} ${cy}, ${p2.x} ${cy}, ${p2.x} ${p2.y}`;
        labelX = (p1.x + p2.x) / 2;
        labelY = cy + 6;
        angleDeg = 90;
      } else {
        const cx = Math.max(p1.x, p2.x) + bow;
        path = `M ${p1.x} ${p1.y} C ${cx} ${p1.y}, ${cx} ${p2.y}, ${p2.x} ${p2.y}`;
        labelX = cx - 4;
        labelY = (p1.y + p2.y) / 2;
        angleDeg = 180;
      }
      endX = p2.x;
      endY = p2.y;
    } else {
      const startSide = isHorizontal ? (isReversed ? 'left' : 'right') : 'bottom';
      const endSide = isHorizontal ? (isReversed ? 'right' : 'left') : 'top';
      const p1 = portPoint(src, startSide);
      const p2 = portPoint(dst, endSide);
      let c1x: number;
      let c1y: number;
      let c2x: number;
      let c2y: number;
      if (isHorizontal) {
        const dx = (p2.x - p1.x) * 0.5;
        c1x = p1.x + dx;
        c1y = p1.y;
        c2x = p2.x - dx;
        c2y = p2.y;
      } else {
        const dy = (p2.y - p1.y) * 0.5;
        c1x = p1.x;
        c1y = p1.y + dy;
        c2x = p2.x;
        c2y = p2.y - dy;
      }
      path = `M ${p1.x} ${p1.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
      labelX = 0.125 * p1.x + 0.375 * c1x + 0.375 * c2x + 0.125 * p2.x;
      labelY = 0.125 * p1.y + 0.375 * c1y + 0.375 * c2y + 0.125 * p2.y;
      endX = p2.x;
      endY = p2.y;
      angleDeg = (Math.atan2(p2.y - c2y, p2.x - c2x) * 180) / Math.PI;
    }

    return {
      ...edge,
      id: `${edge.from}->${edge.to}#${idx}`,
      path,
      labelX: Math.round(labelX),
      labelY: Math.round(labelY),
      endX: Math.round(endX),
      endY: Math.round(endY),
      angleDeg: Math.round(angleDeg * 10) / 10,
      isBackEdge,
    };
  });

  const maxX = laidOutNodes.reduce((m, n) => Math.max(m, n.x + n.width), 0);
  const maxY = laidOutNodes.reduce((m, n) => Math.max(m, n.y + n.height), 0);
  const backEdgeMargin = laidOutEdges.some((e) => e.isBackEdge) ? 36 : 0;

  return {
    title: graph.title,
    direction,
    minX: 0,
    minY: 0,
    width: Math.round(maxX + padding + (isHorizontal ? 0 : backEdgeMargin)),
    height: Math.round(maxY + padding + (isHorizontal ? backEdgeMargin : 0)),
    nodes: laidOutNodes,
    edges: laidOutEdges,
  };
}
