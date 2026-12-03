import React, { useId, useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bug,
  Code2,
  Compass,
  Cpu,
  Globe,
  Layers,
  Network,
  ShieldCheck,
  Waypoints,
} from 'lucide-react';
import type { SubagentRun, SwarmMember } from '../../../types';
import { resolveAgentRoleKind, type AgentRoleKind } from '../../ui/SubagentRoleIcon';
import {
  buildSwarmTopologyEdges,
  formatInspectorModelName,
  isMemberInvolvedInStall,
  memberStateDescription,
  truncateGraphLabel,
  type SwarmGraphData,
} from './swarmBoardHelpers';

export interface SwarmActivityGraphProps {
  members: SwarmMember[];
  parentModelLabel: string;
  parentProvider?: string | null;
  subagentRuns?: SubagentRun[] | null;
  graphData: SwarmGraphData;
  onInspectWorker?: (member: SwarmMember) => void;
}

interface LayoutNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  row: number;
  col: number;
}

interface ComputedEdgeCurve {
  d: string;
  mx: number;
  my: number;
}

const SVG_WIDTH = 460;
const COORD_W = 196;
const COORD_H = 54;
const COORD_X = (SVG_WIDTH - COORD_W) / 2;
const COORD_Y = 14;
const FIRST_WORKER_Y = 132;
const WORKER_H = 68;
const WORKER_ROW_GAP = 54;

function renderSvgRoleIcon(
  kind: AgentRoleKind,
  x: number,
  y: number,
  size: number,
): React.ReactNode {
  const props = {
    x,
    y,
    size,
    strokeWidth: 1.7,
    'aria-hidden': true as const,
    focusable: false as const,
    className: 'swarm-graph-svg-node__role-icon',
  };
  switch (kind) {
    case 'browser':
      return <Globe {...props} />;
    case 'explore':
      return <Compass {...props} />;
    case 'review':
      return <ShieldCheck {...props} />;
    case 'architect':
      return <Layers {...props} />;
    case 'debug':
      return <Bug {...props} />;
    case 'code':
      return <Code2 {...props} />;
    case 'orchestrator':
      return <Waypoints {...props} />;
    case 'bot':
    default:
      return <Cpu {...props} />;
  }
}

function shortMemberStateText(rawState?: string | null): string {
  const state = (rawState ?? 'waiting').trim().toLowerCase();
  if (state === 'working') return 'Working';
  if (state === 'stopped') return 'Stopped';
  if (state === 'killed') return 'Killed';
  return 'Sleeping';
}

function computeEdgeCurve(
  from: LayoutNode,
  to: LayoutNode,
  hasReversePair: boolean,
  cols: number,
  padX: number,
  workerW: number,
  gapX: number,
): ComputedEdgeCurve {
  let sx: number;
  let sy: number;
  let ex: number;
  let ey: number;
  let c1x: number;
  let c1y: number;
  let c2x: number;
  let c2y: number;

  if (from.id === 'coordinator') {
    sx = from.cx;
    sy = from.y + from.height;
    ex = to.cx;
    ey = to.y - 3;

    if (to.row === 0) {
      c1x = sx + (ex - sx) * 0.16;
      c1y = sy + 28;
      c2x = ex - (ex - sx) * 0.16;
      c2y = ey - 28;
    } else {
      const gutterX =
        cols === 2
          ? SVG_WIDTH / 2
          : to.col <= 1
            ? padX + workerW + gapX / 2
            : padX + 2 * workerW + 1.5 * gapX;
      c1x = gutterX;
      c1y = sy + 46;
      c2x = gutterX;
      c2y = ey - 32;
    }
  } else if (to.id === 'coordinator') {
    const leftSide = from.cx <= to.cx;
    const dir = leftSide ? -1 : 1;
    sx = leftSide ? from.x + 14 : from.x + from.width - 14;
    sy = from.y;
    ex = leftSide ? to.x - 3 : to.x + to.width + 3;
    ey = to.cy + 6;
    c1x = sx + dir * 34;
    c1y = sy - 38;
    c2x = ex + dir * 34;
    c2y = ey + 14;
  } else if (from.row === to.row) {
    const goingRight = from.col < to.col;
    sx = from.cx + (goingRight ? 16 : -16);
    sy = from.y + from.height;
    ex = to.cx + (goingRight ? -16 : 16);
    ey = to.y + to.height + 3;
    const span = Math.abs(from.col - to.col);
    const baseDepth = goingRight ? 26 : hasReversePair ? 38 : 28;
    const arcDepth = Math.min(38, baseDepth + (span - 1) * 6);
    c1x = sx + (ex - sx) * 0.25;
    c1y = sy + arcDepth;
    c2x = sx + (ex - sx) * 0.75;
    c2y = ey + arcDepth;
  } else {
    const goingDown = from.row < to.row;
    sx = from.cx;
    sy = goingDown ? from.y + from.height : from.y;
    ex = to.cx;
    ey = goingDown ? to.y - 3 : to.y + to.height + 3;
    const curveOffset = hasReversePair
      ? goingDown
        ? -18
        : 18
      : from.col === to.col
        ? 18
        : 0;
    const midY = (sy + ey) / 2;
    c1x = sx + curveOffset;
    c1y = midY;
    c2x = ex + curveOffset;
    c2y = midY;
  }

  const mx = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * ex;
  const my = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ey;

  return {
    d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    mx,
    my,
  };
}

export const SwarmActivityGraph: React.FC<SwarmActivityGraphProps> = ({
  members,
  parentModelLabel,
  parentProvider = null,
  subagentRuns = null,
  graphData,
  onInspectWorker,
}) => {
  const uid = useId().replace(/:/g, '');
  const markerDefaultId = `${uid}-arrow-default`;
  const markerActiveId = `${uid}-arrow-active`;
  const markerStallId = `${uid}-arrow-stall`;

  const layout = useMemo(() => {
    const count = members.length;
    const cols = count <= 3 ? Math.max(1, count) : count === 4 ? 2 : 3;
    const gapX = cols === 2 ? 32 : cols === 3 ? 14 : 0;
    const padX = cols === 2 ? 24 : cols === 3 ? 15 : (SVG_WIDTH - 196) / 2;
    const workerW = cols === 1 ? 196 : cols === 2 ? 190 : 134;
    const rows = count === 0 ? 0 : Math.ceil(count / cols);
    const svgHeight =
      count === 0
        ? 124
        : FIRST_WORKER_Y + (rows - 1) * (WORKER_H + WORKER_ROW_GAP) + WORKER_H + 42;

    const coordNode: LayoutNode = {
      id: 'coordinator',
      x: COORD_X,
      y: COORD_Y,
      width: COORD_W,
      height: COORD_H,
      cx: COORD_X + COORD_W / 2,
      cy: COORD_Y + COORD_H / 2,
      row: -1,
      col: 0,
    };

    const nodeById = new Map<string, LayoutNode>([['coordinator', coordNode]]);
    const workerNodes = members.map((member, index) => {
      const row = Math.floor(index / cols);
      const col = index % cols;
      const x = padX + col * (workerW + gapX);
      const y = FIRST_WORKER_Y + row * (WORKER_H + WORKER_ROW_GAP);
      const node: LayoutNode = {
        id: member.name.toLowerCase(),
        x,
        y,
        width: workerW,
        height: WORKER_H,
        cx: x + workerW / 2,
        cy: y + WORKER_H / 2,
        row,
        col,
      };
      nodeById.set(node.id, node);
      return { member, node };
    });

    return { cols, gapX, padX, workerW, svgHeight, coordNode, nodeById, workerNodes };
  }, [members]);

  const computedEdges = useMemo(() => {
    const known = new Set<string>(layout.nodeById.keys());
    const deduped = buildSwarmTopologyEdges(graphData.edges, known, graphData.batonHolder);
    const idSet = new Set(deduped.map((edge) => edge.id));
    return deduped
      .map((edge) => {
        const fromNode = layout.nodeById.get(edge.fromId);
        const toNode = layout.nodeById.get(edge.toId);
        if (!fromNode || !toNode) return null;
        const hasReverse = idSet.has(`${edge.toId}->${edge.fromId}`);
        const curve = computeEdgeCurve(
          fromNode,
          toNode,
          hasReverse,
          layout.cols,
          layout.padX,
          layout.workerW,
          layout.gapX,
        );
        return { edge, curve };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [graphData.edges, graphData.batonHolder, layout]);

  const batonKey = graphData.batonHolder
    ? graphData.batonHolder.replace(/^@#?/, '').trim().toLowerCase()
    : '';
  const coordPosts = graphData.postCountByAuthor.get('coordinator') ?? 0;
  const coordHasBaton = batonKey === 'coordinator';
  const latestStall =
    graphData.stallPosts.length > 0
      ? graphData.stallPosts[graphData.stallPosts.length - 1]
      : null;

  return (
    <div className="swarm-board__scroll swarm-graph" data-testid="swarm-activity-graph">
      <div className="swarm-graph-card swarm-graph-card--topology">
        <div className="swarm-post-card__meta">
          <span className="swarm-post-card__author swarm-graph__card-title">
            <Network size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>Swarm Topology</span>
          </span>
          <div className="swarm-graph__badges">
            {graphData.batonHolder && (
              <span className="subagent-badge subagent-badge--hierarchy">
                Baton: {graphData.batonHolder}
              </span>
            )}
            <span className="subagent-badge">
              {computedEdges.length} {computedEdges.length === 1 ? 'handoff' : 'handoffs'}
            </span>
          </div>
        </div>

        <svg
          data-testid="swarm-topology-svg"
          className="swarm-graph__svg"
          viewBox={`0 0 ${SVG_WIDTH} ${layout.svgHeight}`}
          aria-label="Swarm orchestration topology"
        >
          <defs>
            <marker
              id={markerDefaultId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-graph-svg-arrow" />
            </marker>
            <marker
              id={markerActiveId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path
                d="M 1 1.5 L 8.5 5 L 1 8.5 z"
                className="swarm-graph-svg-arrow swarm-graph-svg-arrow--active"
              />
            </marker>
            <marker
              id={markerStallId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path
                d="M 1 1.5 L 8.5 5 L 1 8.5 z"
                className="swarm-graph-svg-arrow swarm-graph-svg-arrow--stall"
              />
            </marker>
          </defs>

          <g className="swarm-graph__svg-edges">
            {computedEdges.map(({ edge, curve }) => {
              const markerId = edge.hasStall
                ? markerStallId
                : edge.isBatonActive
                  ? markerActiveId
                  : markerDefaultId;
              const edgeClass = [
                'swarm-graph-svg-edge',
                edge.isBatonActive ? 'swarm-graph-svg-edge--active' : '',
                edge.hasStall ? 'swarm-graph-svg-edge--stall' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <path
                  key={edge.id}
                  d={curve.d}
                  fill="none"
                  className={edgeClass}
                  markerEnd={`url(#${markerId})`}
                />
              );
            })}
          </g>

          <g className="swarm-graph__svg-nodes">
            <g
              className={`swarm-graph-svg-node swarm-graph-svg-node--coordinator${
                coordHasBaton ? ' swarm-graph-svg-node--baton' : ''
              }`}
              data-testid="swarm-topology-coordinator"
            >
              <title>
                {`Coordinator (${parentModelLabel}${parentProvider ? ` · ${parentProvider}` : ''}) · ${coordPosts} ${coordPosts === 1 ? 'post' : 'posts'}`}
              </title>
              <rect
                x={layout.coordNode.x}
                y={layout.coordNode.y}
                width={layout.coordNode.width}
                height={layout.coordNode.height}
                rx={8}
                className="swarm-graph-svg-node__bg"
              />
              <Waypoints
                x={layout.coordNode.x + 12}
                y={layout.coordNode.y + 11}
                size={13}
                strokeWidth={1.75}
                aria-hidden="true"
                focusable={false}
                className="swarm-graph-svg-node__role-icon"
              />
              <text
                x={layout.coordNode.x + 30}
                y={layout.coordNode.y + 21}
                className="swarm-graph-svg-node__name"
              >
                Coordinator
              </text>
              <text
                x={layout.coordNode.x + layout.coordNode.width - 10}
                y={layout.coordNode.y + 20.5}
                textAnchor="end"
                className="swarm-graph-svg-node__count"
              >
                {coordPosts}p
              </text>
              <text
                x={layout.coordNode.x + 12}
                y={layout.coordNode.y + 40}
                className="swarm-graph-svg-node__model"
              >
                {truncateGraphLabel(parentModelLabel, 24)}
              </text>
              {coordHasBaton && (
                <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                  <rect
                    x={layout.coordNode.x + layout.coordNode.width - 46}
                    y={layout.coordNode.y + 30}
                    width={36}
                    height={15}
                    rx={6}
                  />
                  <text
                    x={layout.coordNode.x + layout.coordNode.width - 28}
                    y={layout.coordNode.y + 40.5}
                    textAnchor="middle"
                  >
                    baton
                  </text>
                </g>
              )}
            </g>

            {members.length === 0 && (
              <text
                x={SVG_WIDTH / 2}
                y={104}
                textAnchor="middle"
                className="swarm-graph-svg-empty"
              >
                No workers added to this swarm yet.
              </text>
            )}

            {layout.workerNodes.map(({ member, node }) => {
              const matchedRun = (subagentRuns ?? []).find(
                (r) =>
                  r.subagentId === member.subagentId ||
                  r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
              );
              const stateInfo = memberStateDescription(member, matchedRun);
              const normalizedState = (member.state ?? 'waiting').trim().toLowerCase();
              const roleKind = resolveAgentRoleKind({
                role: member.role,
                name: member.name,
              });
              const postCount = graphData.postCountByAuthor.get(member.name) ?? 0;
              const isBaton = batonKey === member.name.toLowerCase();
              const hasStall = isMemberInvolvedInStall(member.name, graphData.stallPosts);
              const formattedModel = formatInspectorModelName(member.model, member.provider);
              const nameMax = layout.cols === 3 ? 9 : 14;
              const modelMax = layout.cols === 3 ? 17 : 25;

              const nodeClasses = [
                'swarm-graph-svg-node',
                onInspectWorker ? 'swarm-graph-svg-node--interactive' : '',
                `swarm-graph-svg-node--${normalizedState}`,
                isBaton ? 'swarm-graph-svg-node--baton' : '',
                hasStall ? 'swarm-graph-svg-node--stall' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const dotClass =
                normalizedState === 'working'
                  ? 'swarm-graph-dot--working'
                  : normalizedState === 'stopped'
                    ? 'swarm-graph-dot--stopped'
                    : normalizedState === 'killed'
                      ? 'swarm-graph-dot--killed'
                      : 'swarm-graph-dot--waiting';

              return (
                <g
                  key={member.name}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect @${member.name} (${member.role})`}
                  data-testid={`swarm-topology-node-${member.name}`}
                  className={nodeClasses}
                  onClick={() => onInspectWorker?.(member)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onInspectWorker?.(member);
                    }
                  }}
                >
                  <title>
                    {`@${member.name} · ${member.role} · ${formattedModel} · ${stateInfo.label} · ${postCount} ${postCount === 1 ? 'post' : 'posts'}`}
                  </title>
                  <rect
                    x={node.x}
                    y={node.y}
                    width={node.width}
                    height={node.height}
                    rx={8}
                    className="swarm-graph-svg-node__bg"
                  />
                  <circle
                    cx={node.x + 12}
                    cy={node.y + 17}
                    r={3.5}
                    className={`swarm-graph-dot ${dotClass}`}
                  />
                  {renderSvgRoleIcon(roleKind, node.x + 20, node.y + 11, 12)}
                  <text
                    x={node.x + 36}
                    y={node.y + 20.5}
                    className="swarm-graph-svg-node__name"
                  >
                    @{truncateGraphLabel(member.name, nameMax)}
                  </text>
                  <text
                    x={node.x + node.width - 9}
                    y={node.y + 20}
                    textAnchor="end"
                    className="swarm-graph-svg-node__count"
                  >
                    {postCount}p
                  </text>
                  <text
                    x={node.x + 10}
                    y={node.y + 38.5}
                    className="swarm-graph-svg-node__model"
                  >
                    {truncateGraphLabel(formattedModel, modelMax)}
                  </text>
                  <text
                    x={node.x + 10}
                    y={node.y + 56}
                    className="swarm-graph-svg-node__status"
                  >
                    {shortMemberStateText(member.state)}
                  </text>
                  {hasStall ? (
                    <g className="swarm-graph-svg-pill swarm-graph-svg-pill--stall">
                      <rect
                        x={node.x + node.width - 42}
                        y={node.y + 44.5}
                        width={34}
                        height={15}
                        rx={6}
                      />
                      <text
                        x={node.x + node.width - 25}
                        y={node.y + 55}
                        textAnchor="middle"
                      >
                        stall
                      </text>
                    </g>
                  ) : isBaton ? (
                    <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                      <rect
                        x={node.x + node.width - 44}
                        y={node.y + 44.5}
                        width={36}
                        height={15}
                        rx={6}
                      />
                      <text
                        x={node.x + node.width - 26}
                        y={node.y + 55}
                        textAnchor="middle"
                      >
                        baton
                      </text>
                    </g>
                  ) : matchedRun && matchedRun.stepCount > 0 ? (
                    <text
                      x={node.x + node.width - 9}
                      y={node.y + 56}
                      textAnchor="end"
                      className="swarm-graph-svg-node__count"
                    >
                      {matchedRun.stepCount}s
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>

          <g className="swarm-graph__svg-labels">
            {computedEdges.map(({ edge, curve }) => {
              const badgeText =
                edge.count > 1 ? `#${edge.latestSeq} ×${edge.count}` : `#${edge.latestSeq}`;
              const pillW = Math.max(24, badgeText.length * 6.5 + 10);
              const labelClass = [
                'swarm-graph-svg-edge-label',
                edge.isBatonActive ? 'swarm-graph-svg-edge-label--active' : '',
                edge.hasStall ? 'swarm-graph-svg-edge-label--stall' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <g key={`${edge.id}-label`} className={labelClass}>
                  <rect
                    x={curve.mx - pillW / 2}
                    y={curve.my - 8}
                    width={pillW}
                    height={16}
                    rx={6}
                  />
                  <text x={curve.mx} y={curve.my + 3.5} textAnchor="middle">
                    {badgeText}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {latestStall && (
        <div className="swarm-graph__stall" role="status">
          <AlertTriangle size={13} strokeWidth={1.7} aria-hidden="true" />
          <span>
            [stall] flagged on post #{latestStall.seq} by @{latestStall.author}
          </span>
        </div>
      )}

      <div className="swarm-graph-card">
        <span className="swarm-post-card__author">Handoff Trail</span>
        <div className="swarm-graph__edges">
          {graphData.edges.length === 0 ? (
            <span className="swarm-post-card__time">
              No @mention edges recorded yet.
            </span>
          ) : (
            graphData.edges.map((edge, idx) => (
              <div
                key={`${edge.seq}-${idx}`}
                className={`swarm-graph__edge${edge.isStall ? ' swarm-graph__edge--stall' : ''}`}
              >
                <span className="swarm-graph__edge-flow">
                  <span>{edge.from}</span>
                  <ArrowRight size={11} strokeWidth={1.75} aria-hidden="true" />
                  <span>{edge.to}</span>
                </span>
                <span className="swarm-graph__badges">
                  {edge.isStall && (
                    <span className="subagent-badge swarm-badge--stall">stall</span>
                  )}
                  <span className="subagent-badge">
                    #{edge.channel} · #{edge.seq}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
