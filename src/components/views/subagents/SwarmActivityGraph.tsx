import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { resolvePackCharacter } from '../../../lib/packCharacters';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { SubagentRun, SwarmBoardPost, SwarmMember, SwarmState } from '../../../types';
import { PackPoseFigure } from '../../ui/PackCharacterAvatar';
import {
  buildSwarmGraphData,
  isMemberInvolvedInStall,
  type ParsedMentionEdge,
  type SwarmGraphData,
} from './swarmBoardHelpers';
import { exportSvgTimelineGif } from './swarmGifExport';
import {
  SVG_CONSTELLATION_WIDTH,
  SwarmMentionsConstellation,
} from './SwarmMentionsConstellation';
import { SwarmPackTerritoryMap } from './SwarmPackTerritoryMap';
import { SwarmGraphTopStrip, SwarmReplayHud, type ReplayHudFrame } from './SwarmReplayHud';
import './swarm-members-graph-raw.css';
import './swarm-constellation.css';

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

function formatTimelineDuration(frames: ReplayHudFrame[]): string {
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

function expandAllEdgesForPosts(posts: SwarmBoardPost[], members: SwarmMember[]): ParsedMentionEdge[] {
  const expanded: ParsedMentionEdge[] = [];
  const targets = members
    .filter((m) => (m.state ?? '').toLowerCase() !== 'killed')
    .map((m) => m.name);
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
  const { t } = useMessages(subagentsCampaignsMessages);
  const svgRef = useRef<SVGSVGElement>(null);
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

  const replayFrames = useMemo<ReplayHudFrame[]>(() => {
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
    const bySeq = new Map<number, ReplayHudFrame>();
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
      const allEdges = [...base.edges, ...expandAllEdgesForPosts(scopedPosts, members)].sort(
        (a, b) => a.seq - b.seq,
      );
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

  const batonKey = effectiveGraphData.batonHolder
    ? effectiveGraphData.batonHolder.replace(/^@#?/, '').trim().toLowerCase()
    : '';
  const latestStall =
    effectiveGraphData.stallPosts.length > 0
      ? effectiveGraphData.stallPosts[effectiveGraphData.stallPosts.length - 1]
      : null;
  const batonMember = useMemo(
    () => members.find((m) => m.name.toLowerCase() === batonKey) ?? null,
    [members, batonKey],
  );
  const latestEdge = effectiveGraphData.edges[effectiveGraphData.edges.length - 1] ?? null;
  const speakerKey = latestEdge
    ? latestEdge.from.replace(/^@#?/, '').trim().toLowerCase()
    : batonKey;
  const speakerMember = useMemo(
    () => members.find((m) => m.name.toLowerCase() === speakerKey) ?? (speakerKey === 'coordinator' ? null : batonMember),
    [members, speakerKey, batonMember],
  );
  const speakerChar = resolvePackCharacter({
    name: speakerMember?.name ?? 'coordinator',
    role: speakerMember?.role ?? 'Coordinator',
    systemRole: speakerMember?.systemRole,
    isCoordinator: !speakerMember,
  });
  const speakerState = speakerMember
    ? speakerMember.state
    : members.some((m) => (m.state ?? '').toLowerCase() === 'working')
      ? 'working'
      : 'waiting';
  const speakerStalled = speakerMember
    ? isMemberInvolvedInStall(speakerMember.name, effectiveGraphData.stallPosts)
    : false;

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
    const viewBoxParts = (svgRef.current.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
    const exportHeight = Number.isFinite(viewBoxParts[3]) && viewBoxParts[3] > 0 ? viewBoxParts[3] : 418;
    setIsPlaying(false);
    setExportError(null);
    setExportingGif(true);
    try {
      await exportSvgTimelineGif({
        svgElement: svgRef.current,
        stepCount: replayFrames.length,
        width: SVG_CONSTELLATION_WIDTH,
        height: exportHeight,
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
      setExportError(err instanceof Error ? err.message : t('gifExportFailed'));
    } finally {
      setExportingGif(false);
    }
  };

  const speakerLabel = latestEdge ? latestEdge.from : batonMember ? `@${batonMember.name}` : 'Alpha';
  const targetLabel = latestEdge ? latestEdge.to : null;
  const speakerCaption =
    activeFrame?.summary || batonMember?.currentActivity || batonMember?.role || parentModelLabel;

  return (
    <div
      className="swarm-board__scroll swarm-graph"
      data-testid="swarm-activity-graph"
    >
      <SwarmGraphTopStrip
        totalPosts={totalPosts}
        durationLabel={durationLabel}
        activeGraphView={activeGraphView}
        onChangeView={setActiveGraphView}
        isLive={isLive}
        activeFrame={activeFrame}
      />

      {exportError && (
        <div className="subagent-inspector__error" role="alert">
          {exportError}
        </div>
      )}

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
          <SwarmMentionsConstellation
            svgRef={svgRef}
            members={members}
            visibleMembers={visibleMembers}
            parentModelLabel={parentModelLabel}
            parentProvider={parentProvider}
            subagentRuns={subagentRuns}
            effectiveGraphData={effectiveGraphData}
            isLive={isLive}
            activeSeq={activeFrame?.seq ?? null}
            livePulsedSeq={livePulsedSeq}
            batonKey={batonKey}
            onInspectWorker={onInspectWorker}
          />

          {latestStall && (
            <div className="swarm-graph__stall" role="status">
              <AlertTriangle size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>
                {t('stallFlaggedLine', { seq: latestStall.seq, author: latestStall.author })}
              </span>
            </div>
          )}

          <div
            className={`swarm-graph__speaker-footer ${speakerChar.toneClass}`}
            data-testid="swarm-graph-baton-pose"
          >
            <PackPoseFigure
              name={speakerMember?.name ?? 'coordinator'}
              role={speakerMember?.role ?? 'Coordinator'}
              systemRole={speakerMember?.systemRole}
              isCoordinator={!speakerMember}
              state={speakerState}
              isStalled={speakerStalled}
              variant="floating"
              size="sm"
              animated={speakerState === 'working'}
              rigSize={56}
            />
            <span className="swarm-graph__speaker-flow">
              <span className="swarm-graph__speaker-who">{speakerLabel}</span>
              {targetLabel && (
                <>
                  <ArrowRight size={11} strokeWidth={1.8} aria-hidden="true" />
                  <span className="swarm-graph__speaker-who">{targetLabel}</span>
                </>
              )}
              <span className="swarm-graph__speaker-sep" aria-hidden="true">
                ·
              </span>
              <span className="swarm-graph__speaker-caption">{speakerCaption}</span>
            </span>
          </div>
        </>
      )}

      <SwarmReplayHud
        activeGraphView={activeGraphView}
        activeFrame={activeFrame}
        frameCount={replayFrames.length}
        effectiveIndex={effectiveIndex}
        lastFrameIdx={lastFrameIdx}
        isLive={isLive}
        isPlaying={isPlaying}
        pacing={pacing}
        speed={speed}
        hideInactive={hideInactive}
        expandAll={expandAll}
        exportingGif={exportingGif}
        onJumpStart={handleJumpStart}
        onStepBack={handleStepBack}
        onTogglePlay={handleTogglePlay}
        onStepForward={handleStepForward}
        onScrub={(idx) => {
          setIsPlaying(false);
          setCursorIndex(idx);
          setIsLive(idx >= lastFrameIdx);
        }}
        onJumpLive={handleJumpLive}
        onTogglePacing={() => setPacing((p) => (p === 'even' ? 'realtime' : 'even'))}
        onSelectSpeed={setSpeed}
        onToggleHideInactive={() => setHideInactive((v) => !v)}
        onToggleExpandAll={() => setExpandAll((v) => !v)}
        onExportGif={() => void handleExportGif()}
      />
    </div>
  );
};
