import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Code2,
  Compass,
  FileCode2,
  GitBranch,
  Layers,
  Maximize2,
  MessageSquarePlus,
  Minus,
  Pencil,
  Plus,
  Send,
  X,
} from 'lucide-react';
import { setShared } from '../../../lib/extensions/extensionSharedBus';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { scanOddSpecs, type OddSpecItemDto } from '../../../lib/ipc/oddTracker';
import { listGitTimelineSnapshot, type GitTimelineSnapshotDto } from '../../../lib/ipc/workspaceMods';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentShell,
  InstrumentTabs,
  InstrumentTelemetryStrip,
  type InstrumentTabItem,
  type InstrumentTelemetryItem,
} from '../kit/InstrumentPrimitives';
import {
  buildArchitectureBlueprint,
  buildPlanDag,
  formatScopedNodeEditPrompt,
  type BlueprintNode,
  type PlanDagNode,
} from './planBlueprintGraph';
import './plan-blueprint-map.css';

type MapTabId = 'plan' | 'blueprint';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.15;

const clampZoom = (z: number): number => Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z)) * 100) / 100;
const truncateLabel = (v: string, max: number): string => (v.length <= max ? v : `${v.slice(0, max - 1)}…`);

function bezierEdgePath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(36, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function agentArcPath(x1: number, y1: number, x2: number, y2: number): string {
  return `M ${x1} ${y1} Q ${(x1 + x2) / 2} ${Math.min(y1, y2) - 18}, ${x2} ${y2}`;
}

export const PlanBlueprintMapMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenFile,
  onOpenInDock,
}) => {
  const hostOddSpecs = useModHostSlice('oddSpecs');
  const agents = useModHostSlice('agents');
  const threads = useModHostSlice('threads');
  const gitSlice = useModHostSlice('git');

  const [activeTab, setActiveTab] = useState<MapTabId>(config?.defaultTab === 'blueprint' ? 'blueprint' : 'plan');
  const [viewport, setViewport] = useState({ x: 0, y: 0, zoom: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const panOriginRef = useRef<{ px: number; py: number; vx: number; vy: number } | null>(null);

  const [detailedSpecs, setDetailedSpecs] = useState<OddSpecItemDto[] | null>(null);
  const [gitSnapshot, setGitSnapshot] = useState<GitTimelineSnapshotDto | null>(null);
  const [selectedPlanNodeId, setSelectedPlanNodeId] = useState<string | null>(null);
  const [selectedBpNodeId, setSelectedBpNodeId] = useState<string | null>(null);

  const [mermaidSource, setMermaidSource] = useState<string>(
    typeof config?.mermaidSource === 'string' ? config.mermaidSource : ''
  );
  const [showMermaidSource, setShowMermaidSource] = useState(false);
  const [editPromptOpen, setEditPromptOpen] = useState(false);
  const [editRequestText, setEditRequestText] = useState('');
  const [lastDispatchedNotice, setLastDispatchedNotice] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let cancelled = false;
    const cwd = gitSlice.worktrees[0]?.path ?? null;
    void scanOddSpecs(cwd, false)
      .then((snap) => { if (!cancelled && snap.specs.length > 0) setDetailedSpecs(snap.specs); })
      .catch(() => undefined);
    if (cwd) {
      void listGitTimelineSnapshot(cwd, 8)
        .then((snap) => { if (!cancelled && snap.isGitRepo) setGitSnapshot(snap); })
        .catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [gitSlice.worktrees]);

  const effectiveSpecs = useMemo(
    () => (detailedSpecs && detailedSpecs.length > 0 ? detailedSpecs : hostOddSpecs),
    [detailedSpecs, hostOddSpecs]
  );

  const planGraph = useMemo(
    () => buildPlanDag({ specs: effectiveSpecs, gitSnapshot, gitSlice, agents, threads }),
    [effectiveSpecs, gitSnapshot, gitSlice, agents, threads]
  );

  const blueprintGraph = useMemo(
    () => buildArchitectureBlueprint({ mermaidSource: mermaidSource.trim() || undefined, specs: effectiveSpecs, gitSlice, agents }),
    [mermaidSource, effectiveSpecs, gitSlice, agents]
  );

  const selectedPlanNode: PlanDagNode | null = useMemo(
    () => planGraph.nodes.find((n) => n.id === selectedPlanNodeId) ?? null,
    [planGraph.nodes, selectedPlanNodeId]
  );

  const selectedBpNode: BlueprintNode | null = useMemo(
    () => blueprintGraph.nodes.find((n) => n.id === selectedBpNodeId) ?? null,
    [blueprintGraph.nodes, selectedBpNodeId]
  );

  const intentOpts = useMemo(
    () => ({ explicitUserGesture: true, sourceModId: 'plan-blueprint-map', onLegacyAction: onAction }),
    [onAction]
  );

  const openDockView = useCallback(() => {
    if (onOpenInDock) { onOpenInDock(); return; }
    dispatchModIntent({ type: 'mod.openDock', modId: 'plan-blueprint-map' }, intentOpts);
  }, [intentOpts, onOpenInDock]);

  const handleOpenFile = useCallback(
    (relativePath: string) => {
      if (onOpenFile) { onOpenFile(relativePath); return; }
      dispatchModIntent({ type: 'file.open', path: relativePath }, intentOpts);
    },
    [intentOpts, onOpenFile]
  );

  const handleFocusThread = useCallback(
    (threadId: string) => { dispatchModIntent({ type: 'thread.focus', threadId }, intentOpts); },
    [intentOpts]
  );

  const handleDispatchPrompt = useCallback(
    (text: string, submit = true) => {
      const res = dispatchModIntent({ type: 'prompt.insert', text, submit }, intentOpts);
      if (res.ok) setLastDispatchedNotice('Sent to active agent');
    },
    [intentOpts]
  );

  const handleSelectPlanNode = useCallback((node: PlanDagNode) => {
    setSelectedPlanNodeId(node.id);
    setShared('plan-blueprint.selected-node', {
      tab: 'plan',
      id: node.id,
      label: node.label,
      inferred: node.inferred,
      relativePath: node.relativePath ?? null,
    });
  }, []);

  const handleSelectBpNode = useCallback((node: BlueprintNode) => {
    setSelectedBpNodeId(node.id);
    setLastDispatchedNotice(null);
    setShared('plan-blueprint.selected-node', { tab: 'blueprint', id: node.id, label: node.label, group: node.group });
  }, []);

  const openScopedEditBox = useCallback(() => {
    if (!selectedBpNode) return;
    setEditPromptOpen(true);
    setLastDispatchedNotice(null);
    window.setTimeout(() => editInputRef.current?.focus(), 0);
  }, [selectedBpNode]);

  const submitScopedEdit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!selectedBpNode || !editRequestText.trim()) return;
      handleDispatchPrompt(formatScopedNodeEditPrompt(selectedBpNode, editRequestText), true);
      setEditRequestText('');
      setEditPromptOpen(false);
    },
    [editRequestText, handleDispatchPrompt, selectedBpNode]
  );

  useEffect(() => {
    if (activeTab !== 'blueprint' || !selectedBpNode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if ((e.key === 'e' || e.key === 'E') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        openScopedEditBox();
      } else if (e.key === 'Escape' && editPromptOpen) {
        setEditPromptOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, editPromptOpen, openScopedEditBox, selectedBpNode]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.pbm-node, .pbm-canvas-toolbar, .pbm-edit-popover')) return;
    panOriginRef.current = { px: e.clientX, py: e.clientY, vx: viewport.x, vy: viewport.y };
    setIsPanning(true);
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const o = panOriginRef.current;
    if (!o) return;
    setViewport((v) => ({ ...v, x: o.vx + (e.clientX - o.px), y: o.vy + (e.clientY - o.py) }));
  };
  const handlePointerUp = () => { panOriginRef.current = null; setIsPanning(false); };

  if (region === 'status-bar' || slot === 'status-bar') {
    return (
      <button
        type="button"
        className="pbm-statusbar-chip"
        data-testid="plan-blueprint-statusbar"
        onClick={openDockView}
        title="Open Live Plan & Blueprint Map"
      >
        <Compass size={12} aria-hidden="true" />
        <span>{planGraph.source === 'inferred' ? `INFERRED · ${planGraph.nodes.length}n` : `Plan ${planGraph.completionPct}%`}</span>
        {planGraph.agentArcs.length > 0 && <span className="pbm-pill" data-tone="accent">{planGraph.agentArcs.length} live</span>}
      </button>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section className="pbm-sidebar-card" data-testid="plan-blueprint-sidebar" aria-label="Live Plan & Blueprint Map">
        <div className="pbm-sidebar-head">
          <button type="button" className="pbm-sidebar-title" onClick={openDockView}>
            <Compass size={13} aria-hidden="true" />
            <span>Plan &amp; Blueprint</span>
          </button>
          <span className="pbm-pill" data-tone={planGraph.source === 'inferred' ? 'warn' : 'ok'}>
            {planGraph.source === 'inferred' ? 'INFERRED' : `${planGraph.completionPct}%`}
          </span>
        </div>
        {planGraph.nodes.length === 0 ? (
          <div className="pbm-edit-hint" data-testid="plan-blueprint-sidebar-empty">No ODD plans or git branches detected.</div>
        ) : (
          <div className="pbm-sidebar-list">
            {planGraph.nodes.slice(0, 4).map((node) => (
              <button key={node.id} type="button" className="pbm-sidebar-node" onClick={openDockView}>
                <span className="pbm-sidebar-node__label">{node.label}</span>
                <span className="pbm-sidebar-node__pct">{node.inferred ? 'INF' : `${node.progressPct}%`}</span>
              </button>
            ))}
          </div>
        )}
        {planGraph.agentArcs.length > 0 && (
          <div className="pbm-edit-hint" data-testid="plan-blueprint-sidebar-live">{planGraph.agentArcs[0].badgeText}</div>
        )}
      </section>
    );
  }

  const tabs: InstrumentTabItem[] = [
    { id: 'plan', label: 'Live Plan DAG', icon: <GitBranch size={12} />, count: planGraph.nodes.length },
    { id: 'blueprint', label: 'Architecture Blueprint', icon: <Layers size={12} />, count: blueprintGraph.nodes.length },
  ];

  const telemetryItems: InstrumentTelemetryItem[] =
    activeTab === 'plan'
      ? [
          { id: 'source', label: 'Source', value: planGraph.source === 'inferred' ? 'INFERRED (Git)' : 'ODD Specs', tone: planGraph.source === 'inferred' ? 'warn' : 'ok' },
          { id: 'progress', label: 'Completion', value: `${planGraph.completionPct}%`, tone: planGraph.completionPct === 100 ? 'ok' : 'accent', sparkPct: planGraph.completionPct },
          { id: 'arcs', label: 'Live Edits', value: planGraph.agentArcs.length, tone: planGraph.agentArcs.length > 0 ? 'accent' : 'neutral' },
          { id: 'trails', label: 'Trails', value: planGraph.agentTrails.length, tone: 'neutral' },
        ]
      : [
          { id: 'bp-source', label: 'Blueprint', value: blueprintGraph.source === 'mermaid' ? 'Mermaid' : 'Workspace', tone: 'accent' },
          { id: 'bp-nodes', label: 'Nodes', value: blueprintGraph.nodes.length, tone: 'neutral' },
          { id: 'bp-edges', label: 'Links', value: blueprintGraph.edges.length, tone: 'neutral' },
          ...(lastDispatchedNotice ? [{ id: 'bp-notice', label: 'Status', value: lastDispatchedNotice, tone: 'ok' as const }] : []),
        ];

  const nodeById = new Map(planGraph.nodes.map((n) => [n.id, n]));
  const bpNodeById = new Map(blueprintGraph.nodes.map((n) => [n.id, n]));

  return (
    <InstrumentShell surface="canvas" density="compact" className="pbm-shell" data-testid="plan-blueprint-map-root">
      <InstrumentHeader
        icon={<Compass size={14} />}
        title="Live Plan & Blueprint Map"
        subtitle={gitSlice.branch || gitSlice.workspaceName}
        badge={planGraph.source === 'inferred' ? 'INFERRED' : `${planGraph.completionPct}%`}
        tone={planGraph.source === 'inferred' ? 'warn' : 'accent'}
        actions={
          activeTab === 'blueprint' ? (
            <button
              type="button"
              className="pbm-tool-btn"
              data-active={showMermaidSource ? 'true' : undefined}
              data-testid="plan-blueprint-mermaid-toggle"
              onClick={() => setShowMermaidSource((prev) => !prev)}
            >
              <Code2 size={12} aria-hidden="true" />
              <span>Mermaid</span>
            </button>
          ) : null
        }
      />

      <InstrumentTabs
        tabs={tabs}
        activeId={activeTab}
        onChange={(id) => { setActiveTab(id as MapTabId); setEditPromptOpen(false); }}
        ariaLabel="Plan and blueprint views"
      />

      <InstrumentTelemetryStrip items={telemetryItems} />

      <div className="pbm-workspace">
        <div className="pbm-canvas-pane">
          {activeTab === 'plan' && planGraph.nodes.length === 0 ? (
            <InstrumentEmpty
              icon={<Compass size={16} />}
              title="No plan graph available"
              hint="Add odd/tasks/*.md specs or open a Git repository to generate an inferred branch & worktree plan."
            />
          ) : (
            <div
              className="pbm-canvas-stage"
              data-testid="plan-blueprint-canvas"
              data-panning={isPanning ? 'true' : undefined}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
            >
              {activeTab === 'plan' ? (
                <svg className="pbm-svg" viewBox={`0 0 ${planGraph.bounds.width} ${planGraph.bounds.height}`} role="img" aria-label="Live Plan DAG Canvas">
                  <g data-testid="plan-dag-viewport" transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
                    {planGraph.phases.map((p) => (
                      <g key={p.id}>
                        <rect className="pbm-phase-box" x={p.x} y={p.y} width={p.width} height={p.height} rx={8} />
                        <text className="pbm-phase-label" x={p.x + 12} y={p.y + 18}>{p.label}</text>
                        <text className="pbm-phase-pct" x={p.x + p.width - 12} y={p.y + 18} textAnchor="end">{p.completionPct}%</text>
                      </g>
                    ))}
                    {planGraph.edges.map((edge) => {
                      const from = nodeById.get(edge.from);
                      const to = nodeById.get(edge.to);
                      if (!from || !to) return null;
                      return (
                        <path
                          key={edge.id}
                          className={`pbm-edge${edge.kind === 'supersedes' ? ' pbm-edge--supersedes' : ''}`}
                          d={bezierEdgePath(from.x + from.width, from.y + from.height / 2, to.x, to.y + to.height / 2)}
                        />
                      );
                    })}
                    {planGraph.agentTrails.map((t) => (
                      <path
                        key={t.id}
                        className="pbm-agent-trail"
                        data-testid={`agent-trail-${t.id}`}
                        d={bezierEdgePath(t.fromX, t.fromY, t.toX, t.toY)}
                      />
                    ))}
                    {planGraph.nodes.map((node) => (
                      <g
                        key={node.id}
                        className="pbm-node"
                        data-testid={`plan-node-${node.id}`}
                        data-status={node.status}
                        data-selected={node.id === selectedPlanNodeId ? 'true' : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={node.label}
                        onClick={() => handleSelectPlanNode(node)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelectPlanNode(node); } }}
                      >
                        <rect className="pbm-node-card" x={node.x} y={node.y} width={node.width} height={node.height} rx={8} />
                        <rect className="pbm-node-accent" x={node.x} y={node.y + 10} width={3} height={node.height - 20} rx={2} />
                        <text className="pbm-node-title" x={node.x + 12} y={node.y + 24}>{truncateLabel(node.label, node.inferred ? 20 : 27)}</text>
                        {node.inferred && (
                          <g>
                            <rect className="pbm-node-badge-bg" x={node.x + node.width - 62} y={node.y + 11} width={52} height={16} rx={8} />
                            <text className="pbm-node-badge-text" x={node.x + node.width - 36} y={node.y + 22} textAnchor="middle">INFERRED</text>
                          </g>
                        )}
                        <text className="pbm-node-sub" x={node.x + 12} y={node.y + 44}>{truncateLabel(node.subtitle, 30)}</text>
                        <rect className="pbm-node-progress-track" x={node.x + 12} y={node.y + 56} width={node.width - 24} height={5} rx={3} />
                        <rect className="pbm-node-progress-fill" x={node.x + 12} y={node.y + 56} width={Math.round(((node.width - 24) * node.progressPct) / 100)} height={5} rx={3} />
                      </g>
                    ))}
                    {planGraph.agentArcs.map((arc) => {
                      const chipW = Math.min(250, Math.max(146, arc.badgeText.length * 6.4 + 18));
                      return (
                        <g key={arc.id} data-testid={`agent-arc-${arc.agentId}`}>
                          <path className="pbm-agent-arc" data-status={arc.status} d={agentArcPath(arc.fromX, arc.fromY + 12, arc.toX, arc.toY)} />
                          <rect className="pbm-agent-chip-bg" x={arc.fromX - chipW / 2} y={arc.fromY - 11} width={chipW} height={22} rx={11} />
                          <text className="pbm-agent-chip-text" x={arc.fromX} y={arc.fromY + 3} textAnchor="middle">{truncateLabel(arc.badgeText, 36)}</text>
                        </g>
                      );
                    })}
                  </g>
                </svg>
              ) : (
                <svg className="pbm-svg" viewBox={`0 0 ${blueprintGraph.bounds.width} ${blueprintGraph.bounds.height}`} role="img" aria-label="Architecture Blueprint Canvas">
                  <g data-testid="blueprint-viewport" transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
                    {blueprintGraph.groups.map((g) => (
                      <g key={g.id}>
                        <rect className="pbm-phase-box" x={g.x} y={g.y} width={g.width} height={g.height} rx={8} />
                        <text className="pbm-phase-label" x={g.x + 10} y={g.y + 16}>{g.label}</text>
                      </g>
                    ))}
                    {blueprintGraph.edges.map((edge) => {
                      const from = bpNodeById.get(edge.from);
                      const to = bpNodeById.get(edge.to);
                      if (!from || !to) return null;
                      const x1 = from.x + from.width;
                      const y1 = from.y + from.height / 2;
                      const x2 = to.x;
                      const y2 = to.y + to.height / 2;
                      return (
                        <g key={edge.id}>
                          <path className={`pbm-edge${edge.dashed ? ' pbm-edge--dashed' : ''}`} d={bezierEdgePath(x1, y1, x2, y2)} />
                          {edge.label && <text className="pbm-edge-label" x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 5} textAnchor="middle">{edge.label}</text>}
                        </g>
                      );
                    })}
                    {blueprintGraph.nodes.map((node) => (
                      <g
                        key={node.id}
                        className="pbm-node"
                        data-testid={`blueprint-node-${node.id}`}
                        data-status={node.activeAgentCount > 0 ? 'in-progress' : 'pending'}
                        data-selected={node.id === selectedBpNodeId ? 'true' : undefined}
                        role="button"
                        tabIndex={0}
                        aria-label={node.label}
                        onClick={() => handleSelectBpNode(node)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelectBpNode(node); } }}
                      >
                        <rect className="pbm-node-card" x={node.x} y={node.y} width={node.width} height={node.height} rx={8} />
                        <rect className="pbm-node-accent" x={node.x} y={node.y + 10} width={3} height={node.height - 20} rx={2} />
                        <text className="pbm-node-title" x={node.x + 12} y={node.y + 25}>{truncateLabel(node.label, 24)}</text>
                        <text className="pbm-node-sub" x={node.x + 12} y={node.y + 44}>{truncateLabel(`${node.kind} · ${node.id}`, 28)}</text>
                      </g>
                    ))}
                  </g>
                </svg>
              )}

              {activeTab === 'blueprint' && selectedBpNode && editPromptOpen && (
                <form className="pbm-edit-popover" data-testid="blueprint-scoped-edit-form" onSubmit={submitScopedEdit}>
                  <div className="pbm-edit-popover__head">
                    <span>Edit node: {selectedBpNode.label} ({selectedBpNode.id})</span>
                    <button type="button" className="pbm-tool-btn" aria-label="Close scoped edit prompt" onClick={() => setEditPromptOpen(false)}>
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                  <input
                    ref={editInputRef}
                    type="text"
                    className="pbm-edit-input"
                    data-testid="blueprint-scoped-edit-input"
                    value={editRequestText}
                    onChange={(e) => setEditRequestText(e.target.value)}
                    placeholder="Describe the scoped architecture change…"
                  />
                  <div className="pbm-edit-footer">
                    <span className="pbm-edit-hint">Dispatches via kite:insert-prompt</span>
                    <button
                      type="submit"
                      className="pbm-action-btn pbm-action-btn--primary"
                      data-testid="blueprint-scoped-edit-submit"
                      disabled={!editRequestText.trim()}
                    >
                      <Send size={12} aria-hidden="true" />
                      <span>Send to Agent</span>
                    </button>
                  </div>
                </form>
              )}

              <div className="pbm-canvas-toolbar" role="toolbar" aria-label="Canvas zoom controls">
                <button type="button" className="pbm-tool-btn" data-testid="plan-blueprint-zoom-out" aria-label="Zoom out" onClick={() => setViewport((v) => ({ ...v, zoom: clampZoom(v.zoom - ZOOM_STEP) }))}>
                  <Minus size={12} aria-hidden="true" />
                </button>
                <span className="pbm-zoom-readout" data-testid="plan-blueprint-zoom-value">{Math.round(viewport.zoom * 100)}%</span>
                <button type="button" className="pbm-tool-btn" data-testid="plan-blueprint-zoom-in" aria-label="Zoom in" onClick={() => setViewport((v) => ({ ...v, zoom: clampZoom(v.zoom + ZOOM_STEP) }))}>
                  <Plus size={12} aria-hidden="true" />
                </button>
                <button type="button" className="pbm-tool-btn" data-testid="plan-blueprint-zoom-fit" aria-label="Fit canvas" onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}>
                  <Maximize2 size={11} aria-hidden="true" />
                  <span>Fit</span>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'blueprint' && showMermaidSource && (
            <div className="pbm-mermaid-drawer" data-testid="blueprint-mermaid-drawer">
              <textarea
                className="pbm-mermaid-textarea"
                aria-label="Mermaid architecture source"
                value={mermaidSource || blueprintGraph.mermaidSource}
                onChange={(e) => setMermaidSource(e.target.value)}
              />
            </div>
          )}
        </div>

        {activeTab === 'plan' && selectedPlanNode && (
          <aside className="pbm-inspector" data-testid="plan-node-inspector">
            <div className="pbm-inspector__head">
              <h3 className="pbm-inspector__title">{selectedPlanNode.label}</h3>
              <button type="button" className="pbm-tool-btn" aria-label="Close inspector" onClick={() => setSelectedPlanNodeId(null)}>
                <X size={12} aria-hidden="true" />
              </button>
            </div>
            <div className="pbm-inspector__body">
              <div className="pbm-meta-row">
                <span className="pbm-pill" data-tone={selectedPlanNode.inferred ? 'warn' : 'ok'}>
                  {selectedPlanNode.inferred ? 'INFERRED' : selectedPlanNode.status}
                </span>
                <span className="pbm-pill">{selectedPlanNode.phase}</span>
                <span className="pbm-pill">{selectedPlanNode.progressPct}%</span>
              </div>
              <div className="pbm-inspector-actions">
                {selectedPlanNode.relativePath && (
                  <button type="button" className="pbm-action-btn" data-testid="inspector-open-spec" onClick={() => handleOpenFile(selectedPlanNode.relativePath!)}>
                    <FileCode2 size={12} aria-hidden="true" />
                    <span>Open spec file</span>
                  </button>
                )}
                {selectedPlanNode.threadId && (
                  <button type="button" className="pbm-action-btn" data-testid="inspector-focus-thread" onClick={() => handleFocusThread(selectedPlanNode.threadId!)}>
                    <ArrowUpRight size={12} aria-hidden="true" />
                    <span>Inspect linked thread</span>
                  </button>
                )}
                <button
                  type="button"
                  className="pbm-action-btn pbm-action-btn--primary"
                  data-testid="inspector-dispatch-prompt"
                  onClick={() => handleDispatchPrompt(`Continue work on plan node "${selectedPlanNode.label}" (${selectedPlanNode.relativePath ?? selectedPlanNode.id}).`, false)}
                >
                  <MessageSquarePlus size={12} aria-hidden="true" />
                  <span>Dispatch prompt</span>
                </button>
              </div>
              {selectedPlanNode.touchedFiles.length > 0 && (
                <div className="pbm-file-list">
                  <span className="pbm-edit-hint">Touched files</span>
                  {selectedPlanNode.touchedFiles.map((fp) => (
                    <button key={fp} type="button" className="pbm-file-chip" onClick={() => handleOpenFile(fp)}>
                      <FileCode2 size={11} aria-hidden="true" />
                      <span>{fp}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}

        {activeTab === 'blueprint' && selectedBpNode && (
          <aside className="pbm-inspector" data-testid="blueprint-node-inspector">
            <div className="pbm-inspector__head">
              <h3 className="pbm-inspector__title">{selectedBpNode.label}</h3>
              <button
                type="button"
                className="pbm-tool-btn"
                aria-label="Close blueprint inspector"
                onClick={() => { setSelectedBpNodeId(null); setEditPromptOpen(false); }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
            <div className="pbm-inspector__body">
              <div className="pbm-meta-row">
                <span className="pbm-pill" data-tone="accent">{selectedBpNode.kind}</span>
                <span className="pbm-pill">{selectedBpNode.group}</span>
                <span className="pbm-pill">{selectedBpNode.id}</span>
              </div>
              <div className="pbm-inspector-actions">
                <button type="button" className="pbm-action-btn pbm-action-btn--primary" data-testid="blueprint-request-edit-btn" onClick={openScopedEditBox}>
                  <Pencil size={12} aria-hidden="true" />
                  <span>Request edit (E)</span>
                </button>
                {selectedBpNode.fileHint && (
                  <button type="button" className="pbm-action-btn" onClick={() => handleOpenFile(selectedBpNode.fileHint!)}>
                    <FileCode2 size={12} aria-hidden="true" />
                    <span>Open module file</span>
                  </button>
                )}
              </div>
              <span className="pbm-edit-hint">Tip: press E while any blueprint node is selected to send a scoped change request.</span>
            </div>
          </aside>
        )}
      </div>
    </InstrumentShell>
  );
};

export default PlanBlueprintMapMod;
