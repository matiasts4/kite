import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  Hexagon,
  Network,
  Pause,
  Play,
  Radio,
  SkipBack,
  Users,
} from 'lucide-react';
import { PACK_CHARACTERS, resolvePackCharacter } from '../../../lib/packCharacters';
import type { SubagentRun, SwarmBoardPost, SwarmMember, SwarmState } from '../../../types';
import { PackPoseFigure } from '../../ui/PackCharacterAvatar';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import {
  buildSwarmGraphData,
  buildSwarmTopologyEdges,
  formatInspectorModelName,
  isMemberInvolvedInStall,
  memberStateDescription,
  truncateGraphLabel,
  type ParsedMentionEdge,
  type SwarmGraphData,
} from './swarmBoardHelpers';
import { exportSvgTimelineGif } from './swarmGifExport';
import { SwarmPackTerritoryMap } from './SwarmPackTerritoryMap';
import './swarm-members-graph-raw.css';

export interface SwarmActivityGraphProps {
  members: SwarmMember[];
  parentModelLabel: string;
  parentProvider?: string | null;
  subagentRuns?: SubagentRun[] | null;
  graphData: SwarmGraphData;
  posts?: SwarmBoardPost[];
  swarmState?: SwarmState | null;
  defaultView?: 'territory' | 'mentions';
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

interface ReplayFrame {
  seq: number;
  author: string;
  summary: string;
  createdAtUnixMs: number;
}

const SVG_WIDTH = 560;
const COORD_W = 276;
const COORD_H = 74;
const COORD_X = (SVG_WIDTH - COORD_W) / 2;
const COORD_Y = 18;
const COORD_PORTRAIT_R = 28;
const WORKER_PORTRAIT_R = 24;
const FIRST_WORKER_Y = 156;
const WORKER_H = 82;
const WORKER_ROW_GAP = 56;
const SPEED_OPTIONS: SelectMenuRow[] = [
  { id: '0.5', title: '0.5x' },
  { id: '1', title: '1x' },
  { id: '2', title: '2x' },
  { id: '4', title: '4x' },
];

function shortMemberStateText(rawState?: string | null): string {
  const state = (rawState ?? 'waiting').trim().toLowerCase();
  if (state === 'working') return 'Working';
  if (state === 'stopped') return 'Stopped';
  if (state === 'killed') return 'Killed';
  return 'Sleeping';
}

function formatTimelineDuration(frames: ReplayFrame[]): string {
  if (frames.length < 2) return '0s';
  const deltaMs = Math.max(0, frames[frames.length - 1].createdAtUnixMs - frames[0].createdAtUnixMs);
  const secs = Math.round(deltaMs / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function computeEdgeCurve(
  from: LayoutNode,
  to: LayoutNode,
  hasReversePair: boolean,
  cols: number,
  padX: number,
  workerW: number,
  gapX: number,
): { d: string; mx: number; my: number } {
  let sx = from.cx;
  let sy = from.y + from.height;
  let ex = to.cx;
  let ey = to.y - 3;
  let c1x = sx;
  let c1y = sy;
  let c2x = ex;
  let c2y = ey;

  if (from.id === 'coordinator') {
    if (to.row === 0) {
      c1x = sx + (ex - sx) * 0.18;
      c1y = sy + 32;
      c2x = ex - (ex - sx) * 0.18;
      c2y = ey - 32;
    } else {
      const gutterX =
        cols === 2 ? SVG_WIDTH / 2 : to.col <= 1 ? padX + workerW + gapX / 2 : padX + 2 * workerW + 1.5 * gapX;
      c1x = gutterX;
      c1y = sy + 52;
      c2x = gutterX;
      c2y = ey - 36;
    }
  } else if (to.id === 'coordinator') {
    const leftSide = from.cx <= to.cx;
    const dir = leftSide ? -1 : 1;
    sx = leftSide ? from.x + 16 : from.x + from.width - 16;
    sy = from.y;
    ex = leftSide ? to.x - 3 : to.x + to.width + 3;
    ey = to.cy + 8;
    c1x = sx + dir * 38;
    c1y = sy - 42;
    c2x = ex + dir * 38;
    c2y = ey + 16;
  } else if (from.row === to.row) {
    const goingRight = from.col < to.col;
    sx = from.cx + (goingRight ? 18 : -18);
    sy = from.y + from.height;
    ex = to.cx + (goingRight ? -18 : 18);
    ey = to.y + to.height + 3;
    const span = Math.abs(from.col - to.col);
    const arcDepth = Math.min(42, (goingRight ? 28 : hasReversePair ? 40 : 30) + (span - 1) * 6);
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
    const curveOffset = hasReversePair ? (goingDown ? -20 : 20) : from.col === to.col ? 20 : 0;
    const midY = (sy + ey) / 2;
    c1x = sx + curveOffset;
    c1y = midY;
    c2x = ex + curveOffset;
    c2y = midY;
  }

  return {
    d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    mx: 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * ex,
    my: 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ey,
  };
}

function expandAllEdgesForPosts(posts: SwarmBoardPost[], members: SwarmMember[]): ParsedMentionEdge[] {
  const expanded: ParsedMentionEdge[] = [];
  const targets = members.filter((m) => (m.state ?? '').toLowerCase() !== 'killed').map((m) => m.name);
  for (const post of posts) {
    if (!/@all\b/i.test(post.text)) continue;
    const author = post.author || 'coordinator';
    const isStall = /\[stall\]/i.test(post.text);
    const channel = (post.channel ?? 'main').replace(/^#/, '');
    for (const target of targets) {
      if (target.toLowerCase() === author.toLowerCase()) continue;
      expanded.push({ seq: post.seq, from: `@${author}`, to: `@${target}`, channel, isStall });
    }
  }
  return expanded;
}

export const SwarmActivityGraph: React.FC<SwarmActivityGraphProps> = ({
  members,
  parentModelLabel,
  parentProvider = null,
  subagentRuns = null,
  graphData,
  posts,
  swarmState = null,
  defaultView = 'territory',
  onInspectWorker,
}) => {
  const uid = useId().replace(/:/g, '');
  const markerDefaultId = `${uid}-arrow-default`;
  const markerActiveId = `${uid}-arrow-active`;
  const markerStallId = `${uid}-arrow-stall`;
  const coordClipId = `${uid}-clip-coord`;

  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeGraphView, setActiveGraphView] = useState<'territory' | 'mentions'>(defaultView);
  const [isLive, setIsLive] = useState(true);
  const [cursorIndex, setCursorIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [pacing, setPacing] = useState<'even' | 'realtime'>('even');
  const [speed, setSpeed] = useState('1');
  const [hideInactive, setHideInactive] = useState(false);
  const [expandAll, setExpandAll] = useState(false);
  const [exportingGif, setExportingGif] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [livePulsedSeq, setLivePulsedSeq] = useState<number | null>(null);
  const prevMaxSeqRef = useRef<number | null>(null);

  const effectiveSwarmState = useMemo<SwarmState>(
    () =>
      swarmState ?? {
        swarmId: 'swarm-graph-fallback',
        title: 'KiteSwarm · La Manada',
        coordinatorModel: parentModelLabel,
        members,
        posts: posts ?? [],
        channels: [{ name: 'main' }],
      },
    [swarmState, parentModelLabel, members, posts],
  );

  const replayFrames = useMemo<ReplayFrame[]>(() => {
    if (posts && posts.length > 0) {
      return [...posts]
        .sort((a, b) => a.seq - b.seq)
        .map((post) => ({
          seq: post.seq,
          author: post.author || 'coordinator',
          summary: post.text.replace(/\s+/g, ' ').trim(),
          createdAtUnixMs: post.createdAtUnixMs,
        }));
    }
    const bySeq = new Map<number, ReplayFrame>();
    for (const edge of graphData.edges) {
      if (!bySeq.has(edge.seq)) {
        bySeq.set(edge.seq, {
          seq: edge.seq,
          author: edge.from.replace(/^@/, ''),
          summary: `${edge.from} -> ${edge.to}`,
          createdAtUnixMs: edge.seq * 1000,
        });
      }
    }
    return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
  }, [posts, graphData.edges]);

  const lastFrameIdx = Math.max(0, replayFrames.length - 1);
  const effectiveIndex = isLive ? lastFrameIdx : Math.min(cursorIndex, lastFrameIdx);
  const activeFrame = replayFrames[effectiveIndex] ?? null;
  const maxLiveSeq = replayFrames.length > 0 ? replayFrames[lastFrameIdx].seq : 0;

  useEffect(() => {
    if (prevMaxSeqRef.current === null) {
      prevMaxSeqRef.current = maxLiveSeq;
      return;
    }
    if (maxLiveSeq > prevMaxSeqRef.current) {
      prevMaxSeqRef.current = maxLiveSeq;
      setLivePulsedSeq(maxLiveSeq);
      const timer = window.setTimeout(() => setLivePulsedSeq(null), 1300);
      return () => window.clearTimeout(timer);
    }
    prevMaxSeqRef.current = maxLiveSeq;
    return undefined;
  }, [maxLiveSeq]);

  useEffect(() => {
    if (!isPlaying || replayFrames.length <= 1) return undefined;
    if (effectiveIndex >= lastFrameIdx) {
      setIsPlaying(false);
      setIsLive(true);
      return undefined;
    }
    const speedMult = Number(speed) || 1;
    let delayMs = 900 / speedMult;
    if (pacing === 'realtime') {
      const curr = replayFrames[effectiveIndex];
      const next = replayFrames[effectiveIndex + 1];
      const delta = next && curr ? next.createdAtUnixMs - curr.createdAtUnixMs : 0;
      if (delta > 0) delayMs = Math.max(220, Math.min(2400, delta / speedMult));
    }
    const timer = window.setTimeout(() => {
      const nextIdx = effectiveIndex + 1;
      setCursorIndex(nextIdx);
      if (nextIdx >= lastFrameIdx) {
        setIsPlaying(false);
        setIsLive(true);
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [isPlaying, effectiveIndex, lastFrameIdx, pacing, speed, replayFrames]);

  const effectiveGraphData = useMemo<SwarmGraphData>(() => {
    if (isLive && !expandAll) return graphData;
    const cutoffSeq = activeFrame?.seq ?? Number.MAX_SAFE_INTEGER;
    if (posts && posts.length > 0) {
      const scopedPosts = isLive ? posts : posts.filter((p) => p.seq <= cutoffSeq);
      const base = buildSwarmGraphData(scopedPosts, isLive ? members : []);
      if (!expandAll) return base;
      const allEdges = [...base.edges, ...expandAllEdgesForPosts(scopedPosts, members)].sort((a, b) => a.seq - b.seq);
      return { ...base, edges: allEdges };
    }
    const scopedEdges = isLive ? graphData.edges : graphData.edges.filter((e) => e.seq <= cutoffSeq);
    const scopedCounts = new Map<string, number>();
    for (const edge of scopedEdges) {
      const author = edge.from.replace(/^@/, '');
      scopedCounts.set(author, (scopedCounts.get(author) ?? 0) + 1);
    }
    const lastEdge = scopedEdges[scopedEdges.length - 1];
    return {
      postCountByAuthor: isLive ? graphData.postCountByAuthor : scopedCounts,
      edges: scopedEdges,
      stallPosts: isLive ? graphData.stallPosts : graphData.stallPosts.filter((p) => p.seq <= cutoffSeq),
      batonHolder: isLive ? graphData.batonHolder : lastEdge?.to ?? graphData.batonHolder,
    };
  }, [isLive, expandAll, graphData, posts, members, activeFrame]);

  const visibleMembers = useMemo(() => {
    if (!hideInactive) return members;
    return members.filter((m) => {
      const st = (m.state ?? 'waiting').toLowerCase();
      return st !== 'killed' && st !== 'stopped';
    });
  }, [members, hideInactive]);

  const layout = useMemo(() => {
    const count = visibleMembers.length;
    const cols = count <= 2 ? Math.max(1, count) : count === 4 ? 2 : 3;
    const gapX = cols === 2 ? 28 : cols === 3 ? 14 : 0;
    const workerW = cols === 1 ? 276 : cols === 2 ? 244 : 170;
    const padX =
      cols === 2 ? 22 : cols === 3 ? (SVG_WIDTH - (3 * workerW + 2 * gapX)) / 2 : (SVG_WIDTH - workerW) / 2;
    const rows = count === 0 ? 0 : Math.ceil(count / cols);
    const svgHeight = count === 0 ? 156 : FIRST_WORKER_Y + (rows - 1) * (WORKER_H + WORKER_ROW_GAP) + WORKER_H + 46;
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
    const workerNodes = visibleMembers.map((member, index) => {
      const row = Math.floor(index / cols);
      const col = index % cols;
      const x = padX + col * (workerW + gapX);
      const y = FIRST_WORKER_Y + row * (WORKER_H + WORKER_ROW_GAP);
      const node: LayoutNode = { id: member.name.toLowerCase(), x, y, width: workerW, height: WORKER_H, cx: x + workerW / 2, cy: y + WORKER_H / 2, row, col };
      nodeById.set(node.id, node);
      return { member, node };
    });
    return { cols, gapX, padX, workerW, svgHeight, coordNode, nodeById, workerNodes };
  }, [visibleMembers]);

  const computedEdges = useMemo(() => {
    const known = new Set<string>(layout.nodeById.keys());
    const deduped = buildSwarmTopologyEdges(effectiveGraphData.edges, known, effectiveGraphData.batonHolder);
    const idSet = new Set(deduped.map((edge) => edge.id));
    const pulseSeq = !isLive ? activeFrame?.seq ?? null : livePulsedSeq;
    return deduped
      .map((edge) => {
        const fromNode = layout.nodeById.get(edge.fromId);
        const toNode = layout.nodeById.get(edge.toId);
        if (!fromNode || !toNode) return null;
        const curve = computeEdgeCurve(fromNode, toNode, idSet.has(`${edge.toId}->${edge.fromId}`), layout.cols, layout.padX, layout.workerW, layout.gapX);
        return { edge, curve, isPulsing: pulseSeq !== null && edge.seqs.includes(pulseSeq) };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [effectiveGraphData.edges, effectiveGraphData.batonHolder, layout, isLive, activeFrame, livePulsedSeq]);

  const batonKey = effectiveGraphData.batonHolder ? effectiveGraphData.batonHolder.replace(/^@#?/, '').trim().toLowerCase() : '';
  const coordPosts = effectiveGraphData.postCountByAuthor.get('coordinator') ?? 0;
  const coordHasBaton = batonKey === 'coordinator';
  const latestStall = effectiveGraphData.stallPosts.length > 0 ? effectiveGraphData.stallPosts[effectiveGraphData.stallPosts.length - 1] : null;
  const batonMember = useMemo(() => members.find((m) => m.name.toLowerCase() === batonKey) ?? null, [members, batonKey]);
  const batonChar = resolvePackCharacter({ name: batonMember?.name ?? 'coordinator', role: batonMember?.role ?? 'Coordinator', systemRole: batonMember?.systemRole, isCoordinator: !batonMember });
  const batonState = batonMember ? batonMember.state : members.some((m) => (m.state ?? '').toLowerCase() === 'working') ? 'working' : 'waiting';
  const batonStalled = batonMember ? isMemberInvolvedInStall(batonMember.name, effectiveGraphData.stallPosts) : false;
  const latestEdge = effectiveGraphData.edges[effectiveGraphData.edges.length - 1] ?? null;

  const totalPosts = posts?.length ?? replayFrames.length;
  const durationLabel = useMemo(() => formatTimelineDuration(replayFrames), [replayFrames]);

  const handleJumpStart = () => {
    if (replayFrames.length === 0) return;
    setIsPlaying(false);
    setIsLive(false);
    setCursorIndex(0);
  };

  const handleTogglePlay = () => {
    if (replayFrames.length <= 1) return;
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (isLive || effectiveIndex >= lastFrameIdx) {
      setCursorIndex(0);
      setIsLive(false);
    }
    setIsPlaying(true);
  };

  const handleStepBack = () => {
    if (replayFrames.length === 0) return;
    setIsPlaying(false);
    setIsLive(false);
    setCursorIndex(Math.max(0, effectiveIndex - 1));
  };

  const handleStepForward = () => {
    if (replayFrames.length === 0) return;
    setIsPlaying(false);
    const nextIdx = Math.min(lastFrameIdx, effectiveIndex + 1);
    setCursorIndex(nextIdx);
    setIsLive(nextIdx >= lastFrameIdx);
  };

  const handleJumpLive = () => {
    setIsPlaying(false);
    setCursorIndex(lastFrameIdx);
    setIsLive(true);
  };

  const handleExportGif = async () => {
    if (!svgRef.current || replayFrames.length === 0 || exportingGif) return;
    const prevLive = isLive;
    const prevCursor = effectiveIndex;
    const prevPlaying = isPlaying;
    setIsPlaying(false);
    setExportError(null);
    setExportingGif(true);
    try {
      await exportSvgTimelineGif({
        svgElement: svgRef.current,
        stepCount: replayFrames.length,
        width: SVG_WIDTH,
        height: layout.svgHeight,
        onSelectStep: (idx) => {
          setIsLive(false);
          setCursorIndex(idx);
        },
        onRestoreState: () => {
          setIsLive(prevLive);
          setCursorIndex(prevCursor);
          setIsPlaying(prevPlaying);
        },
      });
    } catch (err) {
      console.warn('[SwarmActivityGraph] Failed to export GIF89a:', err);
      setExportError(err instanceof Error ? err.message : 'GIF export failed');
    } finally {
      setExportingGif(false);
    }
  };

  const coordPx = layout.coordNode.x + 12 + COORD_PORTRAIT_R;
  const coordPy = layout.coordNode.y + COORD_H / 2;
  const speakerLabel = latestEdge ? latestEdge.from : batonMember ? `@${batonMember.name}` : 'Alpha';
  const targetLabel = latestEdge ? latestEdge.to : null;
  const speakerCaption = activeFrame?.summary || batonMember?.currentActivity || batonMember?.role || parentModelLabel;

  return (
    <div className="swarm-board__scroll swarm-graph" data-testid="swarm-activity-graph">
      <div className="swarm-graph__player" data-testid="swarm-graph-controls">
        <div className="swarm-graph__player-row1">
          <span className="swarm-graph__summary" data-testid="swarm-graph-summary">
            {totalPosts} {totalPosts === 1 ? 'post' : 'posts'} · {durationLabel}
          </span>
          <div className="swarm-graph__view-switch" role="group" aria-label="Graph view mode">
            <button
              type="button"
              data-testid="swarm-graph-view-territory"
              aria-pressed={activeGraphView === 'territory'}
              className={`swarm-graph__seg-btn${activeGraphView === 'territory' ? ' swarm-graph__seg-btn--active' : ''}`}
              onClick={() => setActiveGraphView('territory')}
            >
              <Hexagon size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>Pack</span>
            </button>
            <button
              type="button"
              data-testid="swarm-graph-view-mentions"
              aria-pressed={activeGraphView === 'mentions'}
              className={`swarm-graph__seg-btn${activeGraphView === 'mentions' ? ' swarm-graph__seg-btn--active' : ''}`}
              onClick={() => setActiveGraphView('mentions')}
            >
              <Network size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>Mentions</span>
            </button>
          </div>
        </div>

        <div className="swarm-graph__player-row2">
          <div className="swarm-graph__transport">
            <button
              type="button"
              className="swarm-graph__icon-btn"
              data-testid="swarm-graph-jump-start"
              aria-label="Jump to start"
              disabled={replayFrames.length === 0 || (!isLive && effectiveIndex <= 0)}
              onClick={handleJumpStart}
            >
              <SkipBack size={11} strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="swarm-graph__icon-btn"
              data-testid="swarm-graph-step-back"
              aria-label="Step back"
              disabled={replayFrames.length === 0 || effectiveIndex <= 0}
              onClick={handleStepBack}
            >
              <ChevronLeft size={12} strokeWidth={1.9} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="swarm-graph__icon-btn"
              data-testid="swarm-graph-play-pause"
              aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
              disabled={replayFrames.length <= 1}
              onClick={handleTogglePlay}
            >
              {isPlaying ? <Pause size={11} strokeWidth={1.8} aria-hidden="true" /> : <Play size={11} strokeWidth={1.8} aria-hidden="true" />}
            </button>
            <button
              type="button"
              className="swarm-graph__icon-btn"
              data-testid="swarm-graph-step-forward"
              aria-label="Step forward"
              disabled={replayFrames.length === 0 || isLive}
              onClick={handleStepForward}
            >
              <ChevronRight size={12} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </div>

          <input
            type="range"
            className="swarm-graph__scrubber"
            data-testid="swarm-graph-scrubber"
            aria-label="Replay timeline step"
            min={0}
            max={lastFrameIdx}
            value={effectiveIndex}
            disabled={replayFrames.length <= 1}
            onChange={(e) => {
              const idx = Number(e.target.value);
              setIsPlaying(false);
              setCursorIndex(idx);
              setIsLive(idx >= lastFrameIdx);
            }}
          />
          <span className="swarm-graph__step-label" data-testid="swarm-graph-step-label">
            {replayFrames.length > 0 ? `${effectiveIndex + 1}/${replayFrames.length}` : '0/0'}
          </span>

          <button
            type="button"
            data-testid="swarm-graph-live-pill"
            aria-pressed={isLive}
            className={`swarm-graph__live-pill${isLive ? ' swarm-graph__live-pill--active' : ''}`}
            onClick={handleJumpLive}
          >
            <Radio size={10} strokeWidth={2} aria-hidden="true" />
            <span>Live</span>
          </button>

          <button
            type="button"
            data-testid="swarm-graph-pacing-toggle"
            className={`swarm-graph__ctrl-btn${pacing === 'realtime' ? ' swarm-graph__ctrl-btn--active' : ''}`}
            onClick={() => setPacing((p) => (p === 'even' ? 'realtime' : 'even'))}
            title="Switch between even step delay and post timestamp pacing"
          >
            <span>{pacing === 'even' ? 'Even' : 'Real'}</span>
          </button>

          <SelectMenu
            label="Replay speed"
            variant="field"
            className="swarm-graph__speed-select"
            value={speed}
            triggerLabel={`${speed}x`}
            rows={SPEED_OPTIONS}
            onSelect={setSpeed}
          />

          <button
            type="button"
            data-testid="swarm-graph-hide-inactive"
            aria-pressed={hideInactive}
            className={`swarm-graph__ctrl-btn${hideInactive ? ' swarm-graph__ctrl-btn--active' : ''}`}
            onClick={() => setHideInactive((v) => !v)}
          >
            <EyeOff size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>Hide inactive</span>
          </button>

          {activeGraphView === 'mentions' && (
            <>
              <button
                type="button"
                data-testid="swarm-graph-expand-all"
                aria-pressed={expandAll}
                className={`swarm-graph__ctrl-btn${expandAll ? ' swarm-graph__ctrl-btn--active' : ''}`}
                onClick={() => setExpandAll((v) => !v)}
              >
                <Users size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>Expand @all</span>
              </button>
              <button
                type="button"
                data-testid="swarm-graph-export-gif"
                className="swarm-graph__ctrl-btn"
                disabled={replayFrames.length === 0 || exportingGif}
                title="Export topology replay GIF"
                onClick={() => void handleExportGif()}
              >
                <Download size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>{exportingGif ? 'Exporting…' : 'GIF'}</span>
              </button>
            </>
          )}
        </div>

        {!isLive && activeFrame && (
          <div className="swarm-graph__replay-caption" data-testid="swarm-graph-replay-caption">
            <span className="swarm-graph__replay-caption-text">
              #{activeFrame.seq} @{activeFrame.author}: {activeFrame.summary}
            </span>
          </div>
        )}
      </div>

      {exportError && <div className="subagent-inspector__error" role="alert">{exportError}</div>}

      {activeGraphView === 'territory' ? (
        <SwarmPackTerritoryMap
          swarmState={effectiveSwarmState}
          subagentRuns={subagentRuns}
          replaySeq={isLive ? null : (activeFrame?.seq ?? null)}
          hideInactive={hideInactive}
          onInspectWorker={onInspectWorker}
        />
      ) : (
        <>
          <div className="swarm-graph-card swarm-graph-card--topology">
            <svg ref={svgRef} data-testid="swarm-topology-svg" className="swarm-graph__svg" viewBox={`0 0 ${SVG_WIDTH} ${layout.svgHeight}`} aria-label="Swarm orchestration topology">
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
                <clipPath id={coordClipId}><circle cx={coordPx} cy={coordPy} r={COORD_PORTRAIT_R} /></clipPath>
                {layout.workerNodes.map(({ member, node }) => {
                  const wx = node.x + 8 + WORKER_PORTRAIT_R;
                  const wy = node.y + WORKER_H / 2;
                  return (
                    <clipPath key={`clip-${member.name}`} id={`${uid}-clip-${member.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`}>
                      <circle cx={wx} cy={wy} r={WORKER_PORTRAIT_R} />
                    </clipPath>
                  );
                })}
              </defs>

              <g className="swarm-graph__svg-edges">
                {computedEdges.map(({ edge, curve, isPulsing }) => {
                  const markerId = edge.hasStall ? markerStallId : edge.isBatonActive ? markerActiveId : markerDefaultId;
                  const edgeClass = ['swarm-graph-svg-edge', edge.isBatonActive ? 'swarm-graph-svg-edge--active' : '', edge.hasStall ? 'swarm-graph-svg-edge--stall' : '', isPulsing ? 'swarm-graph-svg-edge--pulse' : ''].filter(Boolean).join(' ');
                  return <path key={edge.id} d={curve.d} fill="none" className={edgeClass} markerEnd={`url(#${markerId})`} />;
                })}
              </g>

              <g className="swarm-graph__svg-nodes">
                <g className={`swarm-graph-svg-node swarm-graph-svg-node--coordinator${coordHasBaton ? ' swarm-graph-svg-node--baton' : ''}`} data-testid="swarm-topology-coordinator">
                  <title>{`Coordinator · Alpha (${parentModelLabel}${parentProvider ? ` · ${parentProvider}` : ''}) · ${coordPosts} ${coordPosts === 1 ? 'post' : 'posts'}`}</title>
                  <rect x={layout.coordNode.x} y={layout.coordNode.y} width={layout.coordNode.width} height={layout.coordNode.height} rx={12} className="swarm-graph-svg-node__bg" />
                  <circle cx={coordPx} cy={coordPy} r={COORD_PORTRAIT_R + 2} className="swarm-graph-svg-portrait-ring pack-tone--alpha" />
                  <image href={PACK_CHARACTERS.alpha.bustSrc} x={coordPx - COORD_PORTRAIT_R} y={coordPy - COORD_PORTRAIT_R} width={COORD_PORTRAIT_R * 2} height={COORD_PORTRAIT_R * 2} clipPath={`url(#${coordClipId})`} preserveAspectRatio="xMidYMid slice" />
                  <text x={layout.coordNode.x + 78} y={layout.coordNode.y + 27} className="swarm-graph-svg-node__name">Coordinator</text>
                  <text x={layout.coordNode.x + layout.coordNode.width - 12} y={layout.coordNode.y + 26.5} textAnchor="end" className="swarm-graph-svg-node__count">{coordPosts}p</text>
                  <text x={layout.coordNode.x + 78} y={layout.coordNode.y + 46} className="swarm-graph-svg-node__model">{truncateGraphLabel(parentModelLabel, 24)}</text>
                  <text x={layout.coordNode.x + 78} y={layout.coordNode.y + 62} className="swarm-graph-svg-node__status">Alpha · Lead</text>
                  {coordHasBaton && (
                    <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                      <rect x={layout.coordNode.x + layout.coordNode.width - 50} y={layout.coordNode.y + 50} width={38} height={15} rx={6} />
                      <text x={layout.coordNode.x + layout.coordNode.width - 31} y={layout.coordNode.y + 60.5} textAnchor="middle">baton</text>
                    </g>
                  )}
                </g>

                {visibleMembers.length === 0 && (
                  <text x={SVG_WIDTH / 2} y={128} textAnchor="middle" className="swarm-graph-svg-empty">
                    {members.length === 0 ? 'No workers added to this swarm yet.' : 'All workers hidden by inactive filter.'}
                  </text>
                )}

                {layout.workerNodes.map(({ member, node }) => {
                  const matchedRun = (subagentRuns ?? []).find((r) => r.subagentId === member.subagentId || r.swarmMemberName?.toLowerCase() === member.name.toLowerCase());
                  const stateInfo = memberStateDescription(member, matchedRun);
                  const normalizedState = (member.state ?? 'waiting').trim().toLowerCase();
                  const packChar = resolvePackCharacter({ name: member.name, role: member.role, systemRole: member.systemRole });
                  const postCount = effectiveGraphData.postCountByAuthor.get(member.name) ?? 0;
                  const isBaton = batonKey === member.name.toLowerCase();
                  const hasStall = isMemberInvolvedInStall(member.name, effectiveGraphData.stallPosts);
                  const formattedModel = formatInspectorModelName(member.model, member.provider);
                  const wx = node.x + 8 + WORKER_PORTRAIT_R;
                  const wy = node.y + WORKER_H / 2;
                  const workerClipId = `${uid}-clip-${member.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                  const nodeClasses = ['swarm-graph-svg-node', onInspectWorker ? 'swarm-graph-svg-node--interactive' : '', `swarm-graph-svg-node--${normalizedState}`, isBaton ? 'swarm-graph-svg-node--baton' : '', hasStall ? 'swarm-graph-svg-node--stall' : ''].filter(Boolean).join(' ');
                  const dotClass = normalizedState === 'working' ? 'swarm-graph-dot--working' : normalizedState === 'stopped' ? 'swarm-graph-dot--stopped' : normalizedState === 'killed' ? 'swarm-graph-dot--killed' : 'swarm-graph-dot--waiting';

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
                      <title>{`@${member.name} · ${packChar.name} (${member.role}) · ${formattedModel} · ${stateInfo.label} · ${postCount} ${postCount === 1 ? 'post' : 'posts'}`}</title>
                      <rect x={node.x} y={node.y} width={node.width} height={node.height} rx={12} className="swarm-graph-svg-node__bg" />
                      <circle cx={wx} cy={wy} r={WORKER_PORTRAIT_R + 1.5} className={`swarm-graph-svg-portrait-ring ${packChar.toneClass}`} />
                      <image href={packChar.bustSrc} x={wx - WORKER_PORTRAIT_R} y={wy - WORKER_PORTRAIT_R} width={WORKER_PORTRAIT_R * 2} height={WORKER_PORTRAIT_R * 2} clipPath={`url(#${workerClipId})`} preserveAspectRatio="xMidYMid slice" />
                      <circle cx={wx + WORKER_PORTRAIT_R * 0.72} cy={wy + WORKER_PORTRAIT_R * 0.72} r={4.5} className={`swarm-graph-dot ${dotClass}`} />
                      <text x={node.x + 64} y={node.y + 26} className="swarm-graph-svg-node__name">@{truncateGraphLabel(member.name, layout.cols === 3 ? 9 : 15)}</text>
                      <text x={node.x + node.width - 10} y={node.y + 25.5} textAnchor="end" className="swarm-graph-svg-node__count">{postCount}p</text>
                      <text x={node.x + 64} y={node.y + 44} className="swarm-graph-svg-node__model">{truncateGraphLabel(formattedModel, layout.cols === 3 ? 13 : 20)}</text>
                      <text x={node.x + 64} y={node.y + 64} className="swarm-graph-svg-node__status">{shortMemberStateText(member.state)}</text>
                      {hasStall ? (
                        <g className="swarm-graph-svg-pill swarm-graph-svg-pill--stall">
                          <rect x={node.x + node.width - 44} y={node.y + 52} width={34} height={15} rx={6} />
                          <text x={node.x + node.width - 27} y={node.y + 62.5} textAnchor="middle">stall</text>
                        </g>
                      ) : isBaton ? (
                        <g className="swarm-graph-svg-pill swarm-graph-svg-pill--baton">
                          <rect x={node.x + node.width - 46} y={node.y + 52} width={36} height={15} rx={6} />
                          <text x={node.x + node.width - 28} y={node.y + 62.5} textAnchor="middle">baton</text>
                        </g>
                      ) : matchedRun && matchedRun.stepCount > 0 ? (
                        <text x={node.x + node.width - 10} y={node.y + 64} textAnchor="end" className="swarm-graph-svg-node__count">{matchedRun.stepCount}s</text>
                      ) : null}
                    </g>
                  );
                })}
              </g>

              <g className="swarm-graph__svg-labels">
                {computedEdges.map(({ edge, curve }) => {
                  const badgeText = edge.count > 1 ? `#${edge.latestSeq} ×${edge.count}` : `#${edge.latestSeq}`;
                  const pillW = Math.max(24, badgeText.length * 6.5 + 10);
                  const labelClass = ['swarm-graph-svg-edge-label', edge.isBatonActive ? 'swarm-graph-svg-edge-label--active' : '', edge.hasStall ? 'swarm-graph-svg-edge-label--stall' : ''].filter(Boolean).join(' ');
                  return (
                    <g key={`${edge.id}-label`} className={labelClass}>
                      <rect x={curve.mx - pillW / 2} y={curve.my - 8} width={pillW} height={16} rx={6} />
                      <text x={curve.mx} y={curve.my + 3.5} textAnchor="middle">{badgeText}</text>
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>

          {latestStall && (
            <div className="swarm-graph__stall" role="status">
              <AlertTriangle size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>[stall] flagged on post #{latestStall.seq} by @{latestStall.author}</span>
            </div>
          )}

          <div className={`swarm-graph__speaker-footer ${batonChar.toneClass}`} data-testid="swarm-graph-baton-pose">
            <PackPoseFigure
              name={batonMember?.name ?? 'coordinator'}
              role={batonMember?.role ?? 'Coordinator'}
              systemRole={batonMember?.systemRole}
              isCoordinator={!batonMember}
              state={batonState}
              isStalled={batonStalled}
              variant="floating"
              size="sm"
              animated
              rigSize={42}
            />
            <span className="swarm-graph__speaker-flow">
              <span className="swarm-graph__speaker-who">{speakerLabel}</span>
              {targetLabel && (
                <>
                  <ArrowRight size={11} strokeWidth={1.8} aria-hidden="true" />
                  <span className="swarm-graph__speaker-who">{targetLabel}</span>
                </>
              )}
              <span className="swarm-graph__speaker-sep" aria-hidden="true">·</span>
              <span className="swarm-graph__speaker-caption">{speakerCaption}</span>
            </span>
          </div>
        </>
      )}
    </div>
  );
};
