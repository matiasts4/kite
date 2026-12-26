import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  resolvePackCharacter,
  resolvePackPixelState,
  type PackPixelState,
} from '../../../lib/packCharacters';
import {
  getPackPixelSpriteDataUri,
  mapKiteArchetypeToPixel,
  type PackPixelArchetype,
} from '../../../lib/pack/packPixelPack';
import {
  isStudio3DCharacterPack,
  mapPackPixelStateToStudioEmotion,
  resolveStudio3DPackBot,
  useStudio3DPackOverridesVersion,
} from '../../../lib/pack/studio3dCharacterPacks';
import {
  buildSnapshotCacheKey,
  getCachedStudio3DSnapshot,
  requestStudio3DSnapshot,
  resolveSnapshotBucket,
} from '../../agent-presence/studio3d/studio3dSnapshotPool';
import { resolveFeatureInkColor, type StudioBot3DConfig } from '../../agent-presence/studio3d/types';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import type { SubagentRun, SwarmMember } from '../../../types';
import {
  buildSwarmTopologyEdges,
  formatInspectorModelName,
  isMemberInvolvedInStall,
  memberStateDescription,
  truncateGraphLabel,
  type SwarmGraphData,
  type SwarmTopologyEdge,
} from './swarmBoardHelpers';
import './swarm-members-graph-raw.css';
import './swarm-constellation.css';

export interface SwarmMentionsConstellationProps {
  svgRef: React.RefObject<SVGSVGElement>;
  members: SwarmMember[];
  visibleMembers: SwarmMember[];
  parentModelLabel: string;
  parentProvider?: string | null;
  subagentRuns?: SubagentRun[] | null;
  effectiveGraphData: SwarmGraphData;
  isLive: boolean;
  activeSeq: number | null;
  livePulsedSeq: number | null;
  batonKey: string;
  onInspectWorker?: (member: SwarmMember) => void;
}

interface OrbitalNode {
  id: string;
  cx: number;
  cy: number;
  r: number;
}

const SVG_WIDTH = 560;
const COORD_HALF = 54;
const WORKER_HALF = 44;
const INNER_ORBIT_RX = 188;
const INNER_ORBIT_RY = 156;
const OUTER_ORBIT_RX = 228;
const OUTER_ORBIT_RY = 196;

const ORBIT_ANGLES: Record<number, readonly number[]> = {
  3: [-90, 30, 150],
  4: [-135, -45, 45, 135],
  5: [-90, -18, 54, 126, 198],
  6: [-90, -30, 30, 90, 150, 210],
};

function computeConstellationLayout(visibleMembers: SwarmMember[]) {
  const count = visibleMembers.length;
  const nodeById = new Map<string, OrbitalNode>();

  if (count === 0) {
    const coordNode: OrbitalNode = { id: 'coordinator', cx: SVG_WIDTH / 2, cy: 96, r: COORD_HALF };
    nodeById.set('coordinator', coordNode);
    return {
      svgHeight: 232,
      coordNode,
      workerNodes: [] as Array<{ member: SwarmMember; node: OrbitalNode }>,
      nodeById,
    };
  }

  if (count <= 2) {
    const coordNode: OrbitalNode = { id: 'coordinator', cx: SVG_WIDTH / 2, cy: 76, r: COORD_HALF };
    nodeById.set('coordinator', coordNode);
    const workerY = 252;
    const workerNodes = visibleMembers.map((member, index) => {
      const cx = count === 1 ? SVG_WIDTH / 2 : index === 0 ? 152 : 408;
      const node: OrbitalNode = { id: member.name.toLowerCase(), cx, cy: workerY, r: WORKER_HALF };
      nodeById.set(node.id, node);
      return { member, node };
    });
    return {
      svgHeight: 356,
      coordNode,
      workerNodes,
      nodeById,
    };
  }

  const hasOuter = count > 6;
  const centerY = hasOuter ? 268 : 226;
  const svgHeight = hasOuter ? 572 : 492;
  const coordNode: OrbitalNode = { id: 'coordinator', cx: SVG_WIDTH / 2, cy: centerY, r: COORD_HALF };
  nodeById.set('coordinator', coordNode);

  const innerCount = Math.min(6, count);
  const outerCount = Math.max(0, count - 6);
  const workerNodes = visibleMembers.map((member, index) => {
    let cx = SVG_WIDTH / 2;
    let cy = centerY;
    if (index < 6) {
      const preset = ORBIT_ANGLES[innerCount];
      const deg = preset ? preset[index] : -90 + (index * 360) / innerCount;
      const rad = (deg * Math.PI) / 180;
      cx = coordNode.cx + INNER_ORBIT_RX * Math.cos(rad);
      cy = coordNode.cy + INNER_ORBIT_RY * Math.sin(rad);
    } else {
      const outerIdx = index - 6;
      const deg = -60 + (outerIdx * 360) / Math.max(1, outerCount);
      const rad = (deg * Math.PI) / 180;
      cx = coordNode.cx + OUTER_ORBIT_RX * Math.cos(rad);
      cy = coordNode.cy + OUTER_ORBIT_RY * Math.sin(rad);
    }
    const node: OrbitalNode = { id: member.name.toLowerCase(), cx, cy, r: WORKER_HALF };
    nodeById.set(node.id, node);
    return { member, node };
  });

  return {
    svgHeight,
    coordNode,
    workerNodes,
    nodeById,
  };
}

function computeOrbitalEdgeCurve(
  from: OrbitalNode,
  to: OrbitalNode,
  hasReversePair: boolean,
  coordCenter: OrbitalNode,
): { d: string; mx: number; my: number } {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  let nx = -uy;
  let ny = ux;

  // Bow worker-to-worker arcs outward away from Alpha's center nameplate
  const isOuterEdge = from.id !== 'coordinator' && to.id !== 'coordinator';
  let isCrossCenterChord = false;
  if (isOuterEdge) {
    const midX = (from.cx + to.cx) / 2;
    const midY = (from.cy + to.cy) / 2;
    const outX = midX - coordCenter.cx;
    const outY = midY - coordCenter.cy;
    isCrossCenterChord = Math.hypot(outX, outY) < 28;
    if (isCrossCenterChord) {
      if (ny > 0) {
        nx = -nx;
        ny = -ny;
      }
    } else if (nx * outX + ny * outY < 0) {
      nx = -nx;
      ny = -ny;
    }
  }

  const bendMag = isCrossCenterChord
    ? hasReversePair
      ? from.id < to.id
        ? Math.min(112, dist * 0.34)
        : Math.min(82, dist * 0.24)
      : Math.min(104, dist * 0.32)
    : isOuterEdge
      ? hasReversePair
        ? from.id < to.id
          ? Math.min(72, dist * 0.28)
          : Math.min(44, dist * 0.16)
        : Math.min(64, dist * 0.25)
      : hasReversePair
        ? Math.min(34, dist * 0.16)
        : Math.min(22, dist * 0.12);
  const sideShift = hasReversePair ? 6 : 0;

  let sx = from.cx + ux * (from.r + 12) + nx * sideShift;
  let sy = from.cy + uy * (from.r + 12) + ny * sideShift;
  let ex = to.cx - ux * (to.r + 14) + nx * sideShift;
  let ey = to.cy - uy * (to.r + 14) + ny * sideShift;

  // Keep edge endpoints and curve arcs clear of every node's lower nameplate box
  if (Math.abs(from.cx - to.cx) > 24 && to.cy > from.cy + 16) {
    const sideSign = to.cx >= from.cx ? 1 : -1;
    sx = from.cx + sideSign * (from.r + 16);
    sy = from.cy - 4;
    if (!isOuterEdge && nx * sideSign < 0) {
      nx = -nx;
      ny = -ny;
    }
  } else if (Math.abs(from.cx - to.cx) > 24 && from.cy > to.cy + 16) {
    const sideSign = from.cx <= to.cx ? -1 : 1;
    ex = to.cx + sideSign * (to.r + 22);
    ey = to.cy - 10;
    sx = from.cx + sideSign * 6;
    sy = from.cy - from.r - 12;
    if (!isOuterEdge && hasReversePair) {
      // Keep the return arc bowed slightly inward-top (clear of both bust and lower plate)
      if (nx * sideSign > 0) {
        nx = -nx;
        ny = -ny;
      }
    }
  }

  const c1x = sx + (ex - sx) * 0.28 + nx * bendMag;
  const c1y = sy + (ey - sy) * 0.28 + ny * bendMag;
  const c2x = sx + (ex - sx) * 0.72 + nx * bendMag;
  const c2y = sy + (ey - sy) * 0.72 + ny * bendMag;

  const labelT = !isOuterEdge && to.id === 'coordinator' && from.cy > to.cy + 16 ? 0.34 : 0.5;
  const u = 1 - labelT;
  const mx =
    u * u * u * sx +
    3 * u * u * labelT * c1x +
    3 * u * labelT * labelT * c2x +
    labelT * labelT * labelT * ex;
  const my =
    u * u * u * sy +
    3 * u * u * labelT * c1y +
    3 * u * labelT * labelT * c2y +
    labelT * labelT * labelT * ey;

  return {
    d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    mx,
    my,
  };
}

function buildStudio3DFallbackDataUri(config: StudioBot3DConfig): string {
  const ink = resolveFeatureInkColor(config.color, config.featureInk);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M50 16 C72 16 84 26 84 48 C84 72 72 84 50 84 C28 84 16 72 16 48 C16 26 28 16 50 16 Z" fill="${config.color}"/><ellipse cx="38" cy="48" rx="5.2" ry="7.2" fill="${ink}"/><ellipse cx="62" cy="48" rx="5.2" ry="7.2" fill="${ink}"/><path d="M42 62 Q50 68 58 62" fill="none" stroke="${ink}" stroke-width="3.2" stroke-linecap="round"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const SVG_CONSTELLATION_WIDTH = SVG_WIDTH;

export const SwarmMentionsConstellation: React.FC<SwarmMentionsConstellationProps> = ({
  svgRef,
  members,
  visibleMembers,
  parentModelLabel,
  parentProvider = null,
  subagentRuns = null,
  effectiveGraphData,
  isLive,
  activeSeq,
  livePulsedSeq,
  batonKey,
  onInspectWorker,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const [pixelPreset] = usePackPixelPreset();
  const isStudio3D = isStudio3DCharacterPack(pixelPreset);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const markerDefaultId = `${uid}-arrow-default`;
  const markerActiveId = `${uid}-arrow-active`;
  const markerStallId = `${uid}-arrow-stall`;
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [studio3dSnapshots, setStudio3dSnapshots] = useState<Record<string, string>>({});

  const layout = useMemo(() => computeConstellationLayout(visibleMembers), [visibleMembers]);

  const coordPixelState: PackPixelState = visibleMembers.some(
    (m) => (m.state ?? '').trim().toLowerCase() === 'working',
  )
    ? 'working'
    : 'waiting';

  const studioPortraitRequests = useMemo(() => {
    if (!isStudio3D) return [];
    const seen = new Set<string>();
    const items: Array<{ key: string; archetype: PackPixelArchetype; state: PackPixelState }> = [];
    const add = (archetype: PackPixelArchetype, state: PackPixelState) => {
      const k = `${pixelPreset}:${archetype}:${state}`;
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ key: k, archetype, state });
    };
    add('coordinator', coordPixelState);
    for (const { member } of layout.workerNodes) {
      const packChar = resolvePackCharacter({
        name: member.name,
        role: member.role,
        systemRole: member.systemRole,
      });
      const hasStall = isMemberInvolvedInStall(member.name, effectiveGraphData.stallPosts);
      add(
        mapKiteArchetypeToPixel(packChar.id),
        resolvePackPixelState(member.state, member.failureKind, hasStall),
      );
    }
    return items;
  }, [coordPixelState, effectiveGraphData.stallPosts, isStudio3D, layout.workerNodes, pixelPreset]);

  const overridesVersion = useStudio3DPackOverridesVersion();
  useEffect(() => {
    if (!isStudio3D || studioPortraitRequests.length === 0) return undefined;
    const controller = new AbortController();
    for (const req of studioPortraitRequests) {
      const cfg = resolveStudio3DPackBot(pixelPreset, req.archetype);
      if (!cfg) continue;
      const emotion = mapPackPixelStateToStudioEmotion(req.state);
      const bucket = resolveSnapshotBucket(96);
      const cached = getCachedStudio3DSnapshot(buildSnapshotCacheKey(cfg, bucket, emotion));
      if (cached) {
        setStudio3dSnapshots((prev) => (prev[req.key] === cached ? prev : { ...prev, [req.key]: cached }));
        continue;
      }
      void requestStudio3DSnapshot(cfg, 96, emotion, { signal: controller.signal }).then((url) => {
        if (!controller.signal.aborted && url) {
          setStudio3dSnapshots((prev) => (prev[req.key] === url ? prev : { ...prev, [req.key]: url }));
        }
      });
    }
    return () => controller.abort();
  }, [isStudio3D, overridesVersion, pixelPreset, studioPortraitRequests]);

  const resolvePortraitHref = (archetype: PackPixelArchetype, state: PackPixelState): string => {
    if (!isStudio3D) {
      return getPackPixelSpriteDataUri(archetype, state, pixelPreset);
    }
    const key = `${pixelPreset}:${archetype}:${state}`;
    const ready = studio3dSnapshots[key];
    if (ready) return ready;
    const cfg = resolveStudio3DPackBot(pixelPreset, archetype);
    if (!cfg) return getPackPixelSpriteDataUri(archetype, state, 'pack');
    const cached = getCachedStudio3DSnapshot(
      buildSnapshotCacheKey(cfg, resolveSnapshotBucket(96), mapPackPixelStateToStudioEmotion(state)),
    );
    return cached ?? buildStudio3DFallbackDataUri(cfg);
  };

  const computedEdges = useMemo(() => {
    const known = new Set<string>(layout.nodeById.keys());
    const deduped = buildSwarmTopologyEdges(
      effectiveGraphData.edges,
      known,
      effectiveGraphData.batonHolder,
    );
    const idSet = new Set(deduped.map((e) => e.id));
    const pulseSeq = !isLive ? activeSeq : livePulsedSeq;
    return deduped
      .map((edge: SwarmTopologyEdge) => {
        const fromNode = layout.nodeById.get(edge.fromId);
        const toNode = layout.nodeById.get(edge.toId);
        if (!fromNode || !toNode) return null;
        const curve = computeOrbitalEdgeCurve(
          fromNode,
          toNode,
          idSet.has(`${edge.toId}->${edge.fromId}`),
          layout.coordNode,
        );
        return {
          edge,
          curve,
          isPulsing: pulseSeq !== null && edge.seqs.includes(pulseSeq),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [effectiveGraphData.edges, effectiveGraphData.batonHolder, layout, isLive, activeSeq, livePulsedSeq]);

  const connectedNodeIds = useMemo(() => {
    if (!hoveredNodeId) return null;
    const set = new Set<string>([hoveredNodeId]);
    for (const { edge } of computedEdges) {
      if (edge.fromId === hoveredNodeId) set.add(edge.toId);
      if (edge.toId === hoveredNodeId) set.add(edge.fromId);
    }
    return set;
  }, [hoveredNodeId, computedEdges]);

  const coordPosts = effectiveGraphData.postCountByAuthor.get('coordinator') ?? 0;
  const coordHasBaton = batonKey === 'coordinator';
  const coordDimmed = Boolean(connectedNodeIds && !connectedNodeIds.has('coordinator'));

  return (
    <div className="swarm-constellation__stage">
      <svg
        ref={svgRef}
        data-testid="swarm-topology-svg"
        data-focused-node={hoveredNodeId ?? ''}
        className="swarm-constellation__svg"
        viewBox={`0 0 ${SVG_WIDTH} ${layout.svgHeight}`}
        aria-label={t('constellationAria')}
      >
        <defs>
          <marker id={markerDefaultId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-graph-svg-arrow" />
          </marker>
          <marker id={markerActiveId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-graph-svg-arrow swarm-graph-svg-arrow--active" />
          </marker>
          <marker id={markerStallId} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-graph-svg-arrow swarm-graph-svg-arrow--stall" />
          </marker>
          <radialGradient id={`${uid}-glow-alpha`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" className="swarm-constellation__stop-alpha" stopOpacity="0.28" />
            <stop offset="70%" className="swarm-constellation__stop-alpha" stopOpacity="0.08" />
            <stop offset="100%" className="swarm-constellation__stop-alpha" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-glow-working`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" className="swarm-constellation__stop-working" stopOpacity="0.28" />
            <stop offset="70%" className="swarm-constellation__stop-working" stopOpacity="0.08" />
            <stop offset="100%" className="swarm-constellation__stop-working" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-glow-stall`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" className="swarm-constellation__stop-stall" stopOpacity="0.28" />
            <stop offset="70%" className="swarm-constellation__stop-stall" stopOpacity="0.08" />
            <stop offset="100%" className="swarm-constellation__stop-stall" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${uid}-glow-neutral`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" className="swarm-constellation__stop-neutral" stopOpacity="0.18" />
            <stop offset="70%" className="swarm-constellation__stop-neutral" stopOpacity="0.05" />
            <stop offset="100%" className="swarm-constellation__stop-neutral" stopOpacity="0" />
          </radialGradient>
        </defs>

        <g className="swarm-constellation__terrain" aria-hidden="true">
          <path
            d={`M 0 ${(layout.svgHeight * 0.36).toFixed(1)} Q ${(SVG_WIDTH * 0.30).toFixed(1)} ${(layout.svgHeight * 0.28).toFixed(1)}, ${(SVG_WIDTH * 0.58).toFixed(1)} ${(layout.svgHeight * 0.37).toFixed(1)} T ${SVG_WIDTH} ${(layout.svgHeight * 0.31).toFixed(1)}`}
            className="swarm-constellation__ridge"
          />
          <path
            d={`M 0 ${(layout.svgHeight * 0.74).toFixed(1)} Q ${(SVG_WIDTH * 0.34).toFixed(1)} ${(layout.svgHeight * 0.66).toFixed(1)}, ${(SVG_WIDTH * 0.66).toFixed(1)} ${(layout.svgHeight * 0.76).toFixed(1)} T ${SVG_WIDTH} ${(layout.svgHeight * 0.70).toFixed(1)}`}
            className="swarm-constellation__ridge swarm-constellation__ridge--near"
          />
        </g>

        <g className="swarm-graph__svg-edges">
          {computedEdges.map(({ edge, curve, isPulsing }) => {
            const markerId = edge.hasStall ? markerStallId : edge.isBatonActive ? markerActiveId : markerDefaultId;
            const edgeDimmed = Boolean(
              hoveredNodeId && edge.fromId !== hoveredNodeId && edge.toId !== hoveredNodeId,
            );
            const strokeW = Math.min(3.2, 1.5 + Math.max(0, edge.count - 1) * 0.4);
            const edgeClass = [
              'swarm-graph-svg-edge',
              'swarm-constellation-edge',
              edge.isBatonActive ? 'swarm-graph-svg-edge--active' : '',
              edge.hasStall ? 'swarm-graph-svg-edge--stall' : '',
              isPulsing ? 'swarm-graph-svg-edge--pulse' : '',
              edgeDimmed ? 'swarm-constellation--dimmed' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <g key={edge.id}>
                {(edge.isBatonActive || isPulsing) && !edgeDimmed && (
                  <path d={curve.d} fill="none" className="swarm-constellation__edge-glow" />
                )}
                <path
                  d={curve.d}
                  fill="none"
                  className={edgeClass}
                  strokeWidth={strokeW}
                  markerEnd={`url(#${markerId})`}
                />
              </g>
            );
          })}
        </g>

        <g className="swarm-graph__svg-nodes">
          <g
            data-testid="swarm-topology-coordinator"
            className={[
              'swarm-graph-svg-node',
              'swarm-constellation-node',
              'swarm-graph-svg-node--coordinator',
              'pack-tone--alpha',
              coordHasBaton ? 'swarm-graph-svg-node--baton' : '',
              coordDimmed ? 'swarm-constellation--dimmed' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onMouseEnter={() => setHoveredNodeId('coordinator')}
            onMouseLeave={() => setHoveredNodeId((prev) => (prev === 'coordinator' ? null : prev))}
          >
            <title>
              {t('coordinatorNodeTitle', {
                model: `${parentModelLabel}${parentProvider ? ` · ${parentProvider}` : ''}`,
                count: coordPosts,
                unit: coordPosts === 1 ? t('postSingular') : t('postPlural'),
              })}
            </title>
            <ellipse
              cx={layout.coordNode.cx}
              cy={layout.coordNode.cy + COORD_HALF - 8}
              rx={COORD_HALF + 12}
              ry={18}
              fill={`url(#${uid}-glow-alpha)`}
              className="swarm-constellation__glow"
            />
            <image
              href={resolvePortraitHref('coordinator', coordPixelState)}
              x={layout.coordNode.cx - COORD_HALF}
              y={layout.coordNode.cy - COORD_HALF - 4}
              width={COORD_HALF * 2}
              height={COORD_HALF * 2}
              preserveAspectRatio="xMidYMid meet"
              data-pack-render={isStudio3D ? 'studio3d' : 'pixel'}
              data-pack-preset={pixelPreset}
              data-pack-pixel-archetype="coordinator"
              className={`swarm-constellation__portrait ${isStudio3D ? 'swarm-constellation__portrait--studio3d' : 'swarm-constellation__portrait--pixel'}`}
            />
            <rect
              x={layout.coordNode.cx - 66}
              y={layout.coordNode.cy + COORD_HALF - 6}
              width={132}
              height={32}
              rx={8}
              className="swarm-constellation__plate"
            />
            <text x={layout.coordNode.cx - 58} y={layout.coordNode.cy + COORD_HALF + 7} className="swarm-constellation__title">
              {t('coordinatorNodeLabel')}
            </text>
            <text x={layout.coordNode.cx + 58} y={layout.coordNode.cy + COORD_HALF + 7} textAnchor="end" className="swarm-graph-svg-node__count">
              {coordPosts}p
            </text>
            <text x={layout.coordNode.cx - 58} y={layout.coordNode.cy + COORD_HALF + 20} className="swarm-constellation__subline">
              {truncateGraphLabel(parentModelLabel, 14)}
            </text>
            {coordHasBaton && (
              <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                <rect x={layout.coordNode.cx + 22} y={layout.coordNode.cy + COORD_HALF + 10} width={38} height={14} rx={6} />
                <text x={layout.coordNode.cx + 41} y={layout.coordNode.cy + COORD_HALF + 20} textAnchor="middle">
                  {t('batonBadge')}
                </text>
              </g>
            )}
          </g>

          {visibleMembers.length === 0 && (
            <text x={SVG_WIDTH / 2} y={190} textAnchor="middle" className="swarm-graph-svg-empty">
              {members.length === 0
                ? t('emptyConstellationNoWorkers')
                : t('emptyConstellationHidden')}
            </text>
          )}

          {layout.workerNodes.map(({ member, node }) => {
            const matchedRun = (subagentRuns ?? []).find(
              (r) =>
                r.subagentId === member.subagentId ||
                r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
            );
            const stateInfo = memberStateDescription(member, matchedRun, locale);
            const normalizedState = (member.state ?? 'waiting').trim().toLowerCase();
            const packChar = resolvePackCharacter({
              name: member.name,
              role: member.role,
              systemRole: member.systemRole,
            });
            const postCount = effectiveGraphData.postCountByAuthor.get(member.name) ?? 0;
            const isBaton = batonKey === member.name.toLowerCase();
            const hasStall = isMemberInvolvedInStall(member.name, effectiveGraphData.stallPosts);
            const formattedModel = formatInspectorModelName(member.model, member.provider, locale);
            const nodeDimmed = Boolean(connectedNodeIds && !connectedNodeIds.has(node.id));
            const glowGradientId = hasStall
              ? `${uid}-glow-stall`
              : normalizedState === 'working'
                ? `${uid}-glow-working`
                : isBaton
                  ? `${uid}-glow-alpha`
                  : `${uid}-glow-neutral`;
            const dotClass =
              normalizedState === 'working'
                ? 'swarm-graph-dot--working'
                : normalizedState === 'stopped'
                  ? 'swarm-graph-dot--stopped'
                  : normalizedState === 'killed'
                    ? 'swarm-graph-dot--killed'
                    : 'swarm-graph-dot--waiting';
            const nodeClasses = [
              'swarm-graph-svg-node',
              'swarm-constellation-node',
              packChar.toneClass,
              onInspectWorker ? 'swarm-graph-svg-node--interactive' : '',
              `swarm-graph-svg-node--${normalizedState}`,
              isBaton ? 'swarm-graph-svg-node--baton' : '',
              hasStall ? 'swarm-graph-svg-node--stall' : '',
              nodeDimmed ? 'swarm-constellation--dimmed' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <g
                key={member.name}
                role="button"
                tabIndex={0}
                aria-label={t('inspectNodeAria', { name: member.name, role: member.role })}
                data-testid={`swarm-topology-node-${member.name}`}
                className={nodeClasses}
                onClick={() => onInspectWorker?.(member)}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                onFocus={() => setHoveredNodeId(node.id)}
                onBlur={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onInspectWorker?.(member);
                  }
                }}
              >
                <title>
                  {t('workerNodeTitle', {
                    name: member.name,
                    char: packChar.name,
                    role: member.role,
                    model: formattedModel,
                    state: stateInfo.label,
                    count: postCount,
                    unit: postCount === 1 ? t('postSingular') : t('postPlural'),
                  })}
                </title>
                <ellipse
                  cx={node.cx}
                  cy={node.cy + WORKER_HALF - 8}
                  rx={WORKER_HALF + 10}
                  ry={15}
                  fill={`url(#${glowGradientId})`}
                  className="swarm-constellation__glow"
                />
                <image
                  href={resolvePortraitHref(
                    mapKiteArchetypeToPixel(packChar.id),
                    resolvePackPixelState(member.state, member.failureKind, hasStall),
                  )}
                  x={node.cx - WORKER_HALF}
                  y={node.cy - WORKER_HALF - 4}
                  width={WORKER_HALF * 2}
                  height={WORKER_HALF * 2}
                  preserveAspectRatio="xMidYMid meet"
                  data-pack-render={isStudio3D ? 'studio3d' : 'pixel'}
                  data-pack-preset={pixelPreset}
                  data-pack-pixel-archetype={mapKiteArchetypeToPixel(packChar.id)}
                  data-pack-pixel-state={resolvePackPixelState(member.state, member.failureKind, hasStall)}
                  className={`swarm-constellation__portrait ${isStudio3D ? 'swarm-constellation__portrait--studio3d' : 'swarm-constellation__portrait--pixel'}`}
                />
                <rect x={node.cx - 64} y={node.cy + WORKER_HALF - 6} width={128} height={32} rx={8} className="swarm-constellation__plate" />
                <rect
                  x={node.cx - 57}
                  y={node.cy + WORKER_HALF + 0.5}
                  width={6}
                  height={6}
                  rx={3}
                  className={`swarm-graph-dot ${dotClass}`}
                />
                <text x={node.cx - 47} y={node.cy + WORKER_HALF + 7} className="swarm-constellation__title">
                  @{truncateGraphLabel(member.name, 10)}
                </text>
                <text x={node.cx + 56} y={node.cy + WORKER_HALF + 7} textAnchor="end" className="swarm-graph-svg-node__count">
                  {postCount}p
                </text>
                <text x={node.cx - 57} y={node.cy + WORKER_HALF + 20} className="swarm-constellation__subline">
                  {truncateGraphLabel(formattedModel, 12)}
                </text>
                {hasStall ? (
                  <g className="swarm-graph-svg-pill swarm-graph-svg-pill--stall">
                    <rect x={node.cx + 22} y={node.cy + WORKER_HALF + 10} width={34} height={14} rx={6} />
                    <text x={node.cx + 39} y={node.cy + WORKER_HALF + 20} textAnchor="middle">
                      {t('badgeStall')}
                    </text>
                  </g>
                ) : isBaton ? (
                  <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                    <rect x={node.cx + 20} y={node.cy + WORKER_HALF + 10} width={36} height={14} rx={6} />
                    <text x={node.cx + 38} y={node.cy + WORKER_HALF + 20} textAnchor="middle">
                      {t('batonBadge')}
                    </text>
                  </g>
                ) : matchedRun && matchedRun.stepCount > 0 ? (
                  <text x={node.cx + 56} y={node.cy + WORKER_HALF + 20} textAnchor="end" className="swarm-graph-svg-node__count">
                    {matchedRun.stepCount}s
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>

        <g className="swarm-graph__svg-labels">
          {computedEdges.map(({ edge, curve }) => {
            const edgeDimmed = Boolean(
              hoveredNodeId && edge.fromId !== hoveredNodeId && edge.toId !== hoveredNodeId,
            );
            const badgeText = edge.count > 1 ? `#${edge.latestSeq} ×${edge.count}` : `#${edge.latestSeq}`;
            const pillW = Math.max(24, badgeText.length * 6.4 + 10);
            const labelClass = [
              'swarm-graph-svg-edge-label',
              'swarm-constellation-edge-label',
              edge.isBatonActive ? 'swarm-graph-svg-edge-label--active' : '',
              edge.hasStall ? 'swarm-graph-svg-edge-label--stall' : '',
              edgeDimmed ? 'swarm-constellation--dimmed' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <g key={`${edge.id}-label`} className={labelClass}>
                <rect x={curve.mx - pillW / 2} y={curve.my - 8} width={pillW} height={16} rx={6} />
                <text x={curve.mx} y={curve.my + 3.5} textAnchor="middle">
                  {badgeText}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
};
