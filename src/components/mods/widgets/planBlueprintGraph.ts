import type { OddSpecItemDto, OddSpecTaskItemDto } from '../../../lib/ipc/oddTracker';
import type { GitTimelineSnapshotDto } from '../../../lib/ipc/workspaceMods';
import type { ModAgentItem, ModGitSlice, ModOddSpecItem, ModThreadItem } from '../../../lib/mods/modTypes';

export type OddTaskSummaryDto = OddSpecItemDto | ModOddSpecItem;
export type PlanNodeStatus = 'completed' | 'in-progress' | 'pending' | 'blocked';
export type PlanNodeKind = 'odd-spec' | 'odd-task' | 'inferred-branch' | 'inferred-worktree' | 'inferred-commit';
export type BlueprintNodeKind = 'ui' | 'module' | 'ipc' | 'store' | 'service';

export interface PlanDagNode {
  id: string;
  label: string;
  subtitle: string;
  kind: PlanNodeKind;
  status: PlanNodeStatus;
  inferred: boolean;
  phase: string;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  progressPct: number;
  completedTasks: number;
  totalTasks: number;
  relativePath?: string;
  slug?: string;
  threadId?: string | null;
  highRisk?: boolean;
  touchedFiles: string[];
}

export interface PlanDagEdge {
  id: string;
  from: string;
  to: string;
  kind: 'dependency' | 'phase' | 'supersedes' | 'branch';
  label?: string;
}

export interface PlanPhaseGroup {
  id: string;
  label: string;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  completedCount: number;
  totalCount: number;
  completionPct: number;
}

export interface LiveAgentEditingArc {
  id: string;
  agentId: string;
  agentName: string;
  status: ModAgentItem['status'];
  targetNodeId: string;
  threadId?: string | null;
  file: string;
  editCount: number;
  ageLabel: string;
  badgeText: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

export interface RecentAgentTrail {
  id: string;
  agentId: string;
  agentName: string;
  fromNodeId: string;
  toNodeId: string;
  ageLabel: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
}

export interface PlanDagGraph {
  source: 'odd' | 'inferred';
  nodes: PlanDagNode[];
  edges: PlanDagEdge[];
  phases: PlanPhaseGroup[];
  completionPct: number;
  totalTasks: number;
  completedTasks: number;
  agentArcs: LiveAgentEditingArc[];
  agentTrails: RecentAgentTrail[];
  bounds: { width: number; height: number };
}

export interface BlueprintNode {
  id: string;
  label: string;
  group: string;
  kind: BlueprintNodeKind;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fileHint?: string;
  activeAgentCount: number;
}

export interface BlueprintEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface BlueprintSubgraph {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BlueprintGraph {
  source: 'mermaid' | 'synthesized';
  direction: 'LR' | 'TD';
  nodes: BlueprintNode[];
  edges: BlueprintEdge[];
  groups: BlueprintSubgraph[];
  mermaidSource: string;
  bounds: { width: number; height: number };
}

export interface BuildPlanDagInput {
  specs: readonly OddTaskSummaryDto[];
  gitSnapshot?: GitTimelineSnapshotDto | null;
  gitSlice?: ModGitSlice | null;
  agents?: readonly ModAgentItem[];
  threads?: readonly ModThreadItem[];
}

type UnpositionedPlanNode = Omit<PlanDagNode, 'x' | 'y' | 'width' | 'height' | 'row'>;
type RawBlueprintNode = { id: string; label: string; group: string; fileHint?: string; activeAgentCount: number };

const NODE_W = 216;
const NODE_H = 76;
const LAYER_GAP_X = 76;
const ROW_GAP_Y = 28;
const PAD_X = 40;
const PAD_Y = 58;
const ARC_ROW_Y = 18;

const BP_W = 196;
const BP_H = 64;
const BP_GAP_X = 72;
const BP_GAP_Y = 26;
const BP_PAD_X = 36;
const BP_PAD_Y = 48;

const isFullOddSpec = (spec: OddTaskSummaryDto): spec is OddSpecItemDto =>
  'tasks' in spec && Array.isArray(spec.tasks);

export function formatShortAge(elapsedMs?: number | null): string {
  if (!elapsedMs || !Number.isFinite(elapsedMs) || elapsedMs < 1000) return '0s';
  const sec = Math.floor(elapsedMs / 1000);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h`;
}

const fileBasename = (p: string): string => {
  const parts = p.replace(/\\/g, '/').trim().split('/').filter(Boolean);
  return parts[parts.length - 1] ?? p.trim();
};

const normToken = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function deriveSpecStatus(spec: OddTaskSummaryDto): PlanNodeStatus {
  if (spec.totalTasks > 0 && spec.completedTasks >= spec.totalTasks) return 'completed';
  if (isFullOddSpec(spec)) {
    if (spec.status === 'completed') return 'completed';
    return spec.status === 'in-progress' || spec.completedTasks > 0 ? 'in-progress' : 'pending';
  }
  return spec.completedTasks > 0 || spec.activeTaskId ? 'in-progress' : 'pending';
}

function matchThreadForSpec(spec: OddTaskSummaryDto, threads: readonly ModThreadItem[]): string | null {
  if (threads.length === 0) return null;
  const needles = new Set(
    [...normToken(spec.slug).split(' '), ...normToken(spec.title).split(' ')].filter((w) => w.length >= 3)
  );
  let bestId: string | null = null;
  let bestScore = 0;
  for (const t of threads) {
    const hay = normToken(t.title);
    let score = 0;
    for (const tok of needles) if (hay.includes(tok)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      bestId = t.id;
    }
  }
  return bestScore > 0 ? bestId : null;
}

function layoutPlanPhases(rawNodes: UnpositionedPlanNode[], hasActiveAgents: boolean) {
  const byLayer = new Map<number, UnpositionedPlanNode[]>();
  for (const item of rawNodes) {
    const list = byLayer.get(item.layer) ?? [];
    list.push(item);
    byLayer.set(item.layer, list);
  }
  const sortedLayers = Array.from(byLayer.keys()).sort((a, b) => a - b);
  const topOffset = hasActiveAgents ? PAD_Y + 42 : PAD_Y;
  const nodes: PlanDagNode[] = [];
  const phases: PlanPhaseGroup[] = [];
  let maxX = 480;
  let maxY = 260;

  sortedLayers.forEach((layerKey, colIdx) => {
    const bucket = byLayer.get(layerKey) ?? [];
    const colX = PAD_X + colIdx * (NODE_W + LAYER_GAP_X);
    let completedCount = 0;
    bucket.forEach((item, rowIdx) => {
      const y = topOffset + rowIdx * (NODE_H + ROW_GAP_Y);
      if (item.status === 'completed') completedCount += 1;
      nodes.push({ ...item, layer: colIdx, row: rowIdx, x: colX, y, width: NODE_W, height: NODE_H });
      maxX = Math.max(maxX, colX + NODE_W + PAD_X);
      maxY = Math.max(maxY, y + NODE_H + 44);
    });
    const totalCount = bucket.length;
    phases.push({
      id: `phase-${colIdx}`,
      label: bucket[0]?.phase ?? `Phase ${colIdx + 1}`,
      layer: colIdx,
      x: colX - 14,
      y: topOffset - 30,
      width: NODE_W + 28,
      height: totalCount > 0 ? totalCount * NODE_H + (totalCount - 1) * ROW_GAP_Y + 42 : 120,
      completedCount,
      totalCount,
      completionPct: totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0,
    });
  });

  return { nodes, phases, bounds: { width: maxX, height: maxY } };
}

function buildOddDag(
  specs: readonly OddTaskSummaryDto[],
  threads: readonly ModThreadItem[],
  gitSlice?: ModGitSlice | null
) {
  const modifiedPaths = (gitSlice?.modifiedFiles ?? []).map((f) => f.path);
  const rawNodes: UnpositionedPlanNode[] = [];
  const edges: PlanDagEdge[] = [];
  const rank = (s: PlanNodeStatus) => (s === 'completed' ? 0 : s === 'in-progress' ? 1 : s === 'pending' ? 2 : 3);
  const sortedSpecs = [...specs].sort((a, b) => rank(deriveSpecStatus(a)) - rank(deriveSpecStatus(b)));

  if (sortedSpecs.length === 1 && isFullOddSpec(sortedSpecs[0]) && sortedSpecs[0].tasks.length > 0) {
    const spec = sortedSpecs[0];
    const rootId = `spec:${spec.slug}`;
    const matchedThread = matchThreadForSpec(spec, threads);
    const totalTasks = spec.totalTasks || spec.tasks.length;
    const completedTasks = spec.completedTasks;
    rawNodes.push({
      id: rootId,
      label: spec.title,
      subtitle: `${completedTasks}/${totalTasks} tasks · ${spec.progressPct}%`,
      kind: 'odd-spec',
      status: deriveSpecStatus(spec),
      inferred: false,
      phase: spec.module?.trim() || 'Specification',
      layer: 0,
      progressPct: spec.progressPct,
      completedTasks,
      totalTasks,
      relativePath: spec.relativePath,
      slug: spec.slug,
      threadId: matchedThread,
      touchedFiles: modifiedPaths.slice(0, 4),
    });
    const firstPendingIdx = spec.tasks.findIndex((t) => !t.completed);
    spec.tasks.forEach((task: OddSpecTaskItemDto, idx: number) => {
      const taskNodeId = `task:${spec.slug}:${task.id}`;
      const status: PlanNodeStatus = task.completed ? 'completed' : idx === firstPendingIdx ? 'in-progress' : 'pending';
      const layer = task.completed || status === 'in-progress' ? 1 : 2;
      rawNodes.push({
        id: taskNodeId,
        label: `${task.id} · ${task.description.slice(0, 42)}${task.description.length > 42 ? '…' : ''}`,
        subtitle: task.specs.length > 0 ? task.specs.join(', ') : task.risk ?? 'Task slice',
        kind: 'odd-task',
        status,
        inferred: false,
        phase: layer === 1 ? 'Active Wave' : 'Queued Wave',
        layer,
        progressPct: task.completed ? 100 : status === 'in-progress' ? 50 : 0,
        completedTasks: task.completed ? 1 : 0,
        totalTasks: 1,
        relativePath: spec.relativePath,
        slug: spec.slug,
        threadId: matchedThread,
        highRisk: task.highRisk,
        touchedFiles: status === 'in-progress' ? modifiedPaths.slice(0, 3) : [],
      });
      edges.push({ id: `edge:${rootId}->${taskNodeId}`, from: rootId, to: taskNodeId, kind: 'phase' });
    });
    return { rawNodes, edges, totalTasks, completedTasks };
  }

  const modules = Array.from(
    new Set(sortedSpecs.map((s) => (isFullOddSpec(s) && s.module ? s.module.trim() : '')).filter(Boolean))
  );
  const useModPhases = modules.length >= 2;
  const modLayer = new Map(modules.map((m, idx) => [m, idx]));
  const idBySlug = new Map<string, string>();
  let totalTasks = 0;
  let completedTasks = 0;

  for (const spec of sortedSpecs) {
    const id = `spec:${spec.slug}`;
    idBySlug.set(spec.slug, id);
    const status = deriveSpecStatus(spec);
    const modName = isFullOddSpec(spec) && spec.module ? spec.module.trim() : null;
    const layer = useModPhases
      ? (modName ? (modLayer.get(modName) ?? 0) : modLayer.size)
      : status === 'completed' ? 0 : status === 'in-progress' ? 1 : 2;
    const phase = useModPhases
      ? modName || 'General'
      : status === 'completed' ? 'Completed' : status === 'in-progress' ? 'In Progress' : 'Planned';
    totalTasks += Math.max(0, spec.totalTasks);
    completedTasks += Math.max(0, spec.completedTasks);
    const slugTokens = normToken(spec.slug).split(' ').filter((w) => w.length >= 3);
    rawNodes.push({
      id,
      label: spec.title,
      subtitle: `${spec.completedTasks}/${spec.totalTasks} tasks · ${spec.progressPct}%`,
      kind: 'odd-spec',
      status,
      inferred: false,
      phase,
      layer,
      progressPct: spec.progressPct,
      completedTasks: spec.completedTasks,
      totalTasks: spec.totalTasks,
      relativePath: spec.relativePath,
      slug: spec.slug,
      threadId: matchThreadForSpec(spec, threads),
      highRisk: isFullOddSpec(spec) ? spec.tasks.some((t) => t.highRisk) : false,
      touchedFiles: modifiedPaths.filter((p) => slugTokens.some((tok) => p.toLowerCase().includes(tok))).slice(0, 4),
    });
  }

  for (const spec of sortedSpecs) {
    const fromId = idBySlug.get(spec.slug);
    if (!fromId || !isFullOddSpec(spec)) continue;
    for (const targetSlug of spec.supersedes ?? []) {
      const targetId = idBySlug.get(targetSlug);
      if (targetId && targetId !== fromId) {
        edges.push({ id: `edge:sup:${targetId}->${fromId}`, from: targetId, to: fromId, kind: 'supersedes', label: 'supersedes' });
      }
    }
  }

  if (edges.length === 0 && rawNodes.length > 1) {
    const layers = Array.from(new Set(rawNodes.map((n) => n.layer))).sort((a, b) => a - b);
    for (let i = 0; i < layers.length - 1; i += 1) {
      const anchor = rawNodes.find((n) => n.layer === layers[i]);
      if (!anchor) continue;
      for (const nextNode of rawNodes.filter((n) => n.layer === layers[i + 1])) {
        edges.push({ id: `edge:phase:${anchor.id}->${nextNode.id}`, from: anchor.id, to: nextNode.id, kind: 'phase' });
      }
    }
  }
  return { rawNodes, edges, totalTasks, completedTasks };
}

function buildInferredGitDag(
  gitSnapshot: GitTimelineSnapshotDto | null | undefined,
  gitSlice: ModGitSlice | null | undefined,
  threads: readonly ModThreadItem[]
) {
  const rawNodes: UnpositionedPlanNode[] = [];
  const edges: PlanDagEdge[] = [];
  const modifiedPaths = (gitSlice?.modifiedFiles ?? []).map((f) => f.path);
  const activeThreadId = threads.find((t) => t.isActive)?.id ?? threads[0]?.id ?? null;

  const branches = gitSnapshot?.branches ?? [];
  if (branches.length > 0) {
    branches.slice(0, 5).forEach((br) => {
      rawNodes.push({
        id: `inferred:branch:${br.name}`,
        label: br.name,
        subtitle: br.isCurrent ? `HEAD · ${br.commitShortHash ?? 'active'}` : br.upstream ?? br.commitShortHash ?? 'branch',
        kind: 'inferred-branch',
        status: br.isCurrent ? 'in-progress' : 'pending',
        inferred: true,
        phase: 'Branches',
        layer: 0,
        progressPct: br.isCurrent ? 60 : 20,
        completedTasks: br.isCurrent ? 1 : 0,
        totalTasks: 2,
        threadId: br.isCurrent ? activeThreadId : null,
        touchedFiles: br.isCurrent ? modifiedPaths.slice(0, 4) : [],
      });
    });
  } else if (gitSlice?.branch) {
    rawNodes.push({
      id: `inferred:branch:${gitSlice.branch}`,
      label: gitSlice.branch,
      subtitle: `${gitSlice.changedCount} changed · +${gitSlice.ahead}/-${gitSlice.behind}`,
      kind: 'inferred-branch',
      status: gitSlice.changedCount > 0 ? 'in-progress' : 'completed',
      inferred: true,
      phase: 'Branches',
      layer: 0,
      progressPct: gitSlice.changedCount > 0 ? 55 : 100,
      completedTasks: gitSlice.changedCount > 0 ? 1 : 2,
      totalTasks: 2,
      threadId: activeThreadId,
      touchedFiles: modifiedPaths.slice(0, 4),
    });
  }

  const effectiveWorktrees =
    (gitSnapshot?.worktrees.length ?? 0) > 0
      ? gitSnapshot!.worktrees.slice(0, 4).map((wt, idx) => ({
          id: `inferred:wt:${idx}:${wt.branch ?? fileBasename(wt.path)}`,
          label: wt.branch || fileBasename(wt.path) || 'detached',
          subtitle: wt.isDetached ? `detached @ ${wt.headShortHash ?? 'HEAD'}` : fileBasename(wt.path),
          branch: wt.branch ?? null,
          dirty: idx === 0 ? (gitSnapshot?.dirtyCount ?? gitSlice?.changedCount ?? 0) : 0,
        }))
      : (gitSlice?.worktrees ?? []).slice(0, 4).map((wt, idx) => ({
          id: `inferred:wt:${idx}:${wt.branch || fileBasename(wt.path)}`,
          label: wt.branch || fileBasename(wt.path),
          subtitle: wt.isMain ? 'main worktree' : fileBasename(wt.path),
          branch: wt.branch,
          dirty: wt.dirtyCount ?? 0,
        }));

  effectiveWorktrees.forEach((wt) => {
    rawNodes.push({
      id: wt.id,
      label: wt.label,
      subtitle: wt.dirty > 0 ? `${wt.subtitle} · ${wt.dirty} dirty` : wt.subtitle,
      kind: 'inferred-worktree',
      status: wt.dirty > 0 ? 'in-progress' : 'completed',
      inferred: true,
      phase: 'Worktrees',
      layer: 1,
      progressPct: wt.dirty > 0 ? 50 : 100,
      completedTasks: 1,
      totalTasks: wt.dirty > 0 ? 2 : 1,
      threadId: activeThreadId,
      touchedFiles: wt.dirty > 0 ? modifiedPaths.slice(0, 4) : [],
    });
    const parent = rawNodes.find(
      (n) => n.kind === 'inferred-branch' && (n.label === wt.branch || n.status === 'in-progress')
    );
    if (parent) edges.push({ id: `edge:br-wt:${parent.id}->${wt.id}`, from: parent.id, to: wt.id, kind: 'branch' });
  });

  const commits = gitSnapshot?.commits ?? [];
  if (commits.length > 0) {
    const anchor = rawNodes.find((n) => n.layer === (effectiveWorktrees.length > 0 ? 1 : 0)) ?? rawNodes[0];
    commits.slice(0, 4).forEach((c) => {
      const id = `inferred:commit:${c.shortHash}`;
      rawNodes.push({
        id,
        label: c.subject.slice(0, 40) + (c.subject.length > 40 ? '…' : ''),
        subtitle: `${c.shortHash} · ${c.relativeTime}`,
        kind: 'inferred-commit',
        status: 'completed',
        inferred: true,
        phase: 'Recent Commits',
        layer: effectiveWorktrees.length > 0 ? 2 : 1,
        progressPct: 100,
        completedTasks: 1,
        totalTasks: 1,
        touchedFiles: [],
      });
      if (anchor) edges.push({ id: `edge:wt-commit:${anchor.id}->${id}`, from: anchor.id, to: id, kind: 'dependency' });
    });
  }

  return {
    rawNodes,
    edges,
    totalTasks: rawNodes.reduce((acc, n) => acc + n.totalTasks, 0),
    completedTasks: rawNodes.reduce((acc, n) => acc + n.completedTasks, 0),
  };
}

export function computeAgentOverlays(
  nodes: readonly PlanDagNode[],
  agents: readonly ModAgentItem[],
  threads: readonly ModThreadItem[],
  gitSlice?: ModGitSlice | null
): { agentArcs: LiveAgentEditingArc[]; agentTrails: RecentAgentTrail[] } {
  if (nodes.length === 0 || agents.length === 0) return { agentArcs: [], agentTrails: [] };
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const modifiedFiles = gitSlice?.modifiedFiles ?? [];

  const pickNode = (agent: ModAgentItem, idx: number): PlanDagNode => {
    const thread = agent.threadId ? threadById.get(agent.threadId) : undefined;
    const words = normToken(`${agent.name} ${agent.tool ?? ''} ${thread?.title ?? ''}`).split(' ').filter((w) => w.length >= 3);
    let best: PlanDagNode | null = null;
    let bestScore = 0;
    for (const node of nodes) {
      let score = (agent.threadId && node.threadId === agent.threadId ? 6 : 0) + (node.status === 'in-progress' ? 0.5 : 0);
      const hay = normToken(`${node.label} ${node.slug ?? ''} ${node.phase} ${node.touchedFiles.join(' ')}`);
      for (const w of words) if (hay.includes(w)) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    if (best) return best;
    const inProg = nodes.filter((n) => n.status === 'in-progress');
    return inProg.length > 0 ? inProg[idx % inProg.length] : nodes[idx % nodes.length];
  };

  const activeAgents = agents.filter((a) => a.status === 'running' || a.status === 'needs-you');
  const agentArcs: LiveAgentEditingArc[] = activeAgents.map((agent, idx) => {
    const target = pickNode(agent, idx);
    const primaryFile = target.touchedFiles[0] ?? modifiedFiles[idx % Math.max(1, modifiedFiles.length)]?.path ?? agent.tool ?? 'workspace';
    const fileLabel = fileBasename(primaryFile);
    const editCount = Math.max(1, target.touchedFiles.length || Math.min(modifiedFiles.length, 6) || 1);
    const ageLabel = formatShortAge(agent.elapsedMs);
    return {
      id: `arc:${agent.id}->${target.id}`,
      agentId: agent.id,
      agentName: agent.name,
      status: agent.status,
      targetNodeId: target.id,
      threadId: agent.threadId ?? target.threadId ?? null,
      file: fileLabel,
      editCount,
      ageLabel,
      badgeText: `Editing · ${fileLabel} ×${editCount} · ${ageLabel}`,
      fromX: PAD_X + 90 + idx * 230,
      fromY: ARC_ROW_Y + 14,
      toX: target.x + target.width / 2,
      toY: target.y,
    };
  });

  const agentTrails: RecentAgentTrail[] = [];
  if (nodes.length >= 2) {
    const ordered = [...agents].sort((a, b) => (a.elapsedMs ?? 1e12) - (b.elapsedMs ?? 1e12));
    const seq: Array<{ node: PlanDagNode; agent: ModAgentItem }> = [];
    const seen = new Set<string>();
    ordered.forEach((agent, idx) => {
      const node = pickNode(agent, idx);
      if (!seen.has(node.id)) {
        seen.add(node.id);
        seq.push({ node, agent });
      }
    });
    if (seq.length === 1 && ordered[0]) {
      const other = nodes.find((n) => n.id !== seq[0].node.id);
      if (other) seq.unshift({ node: other, agent: ordered[0] });
    }
    for (let i = 0; i < seq.length - 1; i += 1) {
      const prev = seq[i];
      const next = seq[i + 1];
      agentTrails.push({
        id: `trail:${prev.node.id}->${next.node.id}`,
        agentId: next.agent.id,
        agentName: next.agent.name,
        fromNodeId: prev.node.id,
        toNodeId: next.node.id,
        ageLabel: formatShortAge(next.agent.elapsedMs),
        fromX: prev.node.x + prev.node.width,
        fromY: prev.node.y + prev.node.height * 0.72,
        toX: next.node.x,
        toY: next.node.y + next.node.height * 0.72,
      });
    }
  }
  return { agentArcs, agentTrails };
}

export function buildPlanDag(input: BuildPlanDagInput): PlanDagGraph {
  const agents = input.agents ?? [];
  const threads = input.threads ?? [];
  const hasSpecs = input.specs.length > 0;
  const built = hasSpecs
    ? buildOddDag(input.specs, threads, input.gitSlice)
    : buildInferredGitDag(input.gitSnapshot, input.gitSlice, threads);
  const hasActiveAgents = agents.some((a) => a.status === 'running' || a.status === 'needs-you');
  const { nodes, phases, bounds } = layoutPlanPhases(built.rawNodes, hasActiveAgents);
  const { agentArcs, agentTrails } = computeAgentOverlays(nodes, agents, threads, input.gitSlice);
  const maxArcX = agentArcs.reduce((acc, arc) => Math.max(acc, arc.fromX + 140), bounds.width);
  return {
    source: hasSpecs ? 'odd' : 'inferred',
    nodes,
    edges: built.edges,
    phases,
    completionPct: built.totalTasks > 0 ? Math.round((built.completedTasks / built.totalTasks) * 100) : 0,
    totalTasks: built.totalTasks,
    completedTasks: built.completedTasks,
    agentArcs,
    agentTrails,
    bounds: { width: Math.max(bounds.width, maxArcX), height: bounds.height },
  };
}

function classifyBlueprintKind(id: string, label: string, group: string): BlueprintNodeKind {
  const t = `${id} ${label} ${group}`.toLowerCase();
  if (/ipc|bridge|bus|event|api|rpc/.test(t)) return 'ipc';
  if (/store|db|sqlite|state|cache|memory|git|odd/.test(t)) return 'store';
  if (/ui|view|mod|canvas|panel|dock|component|react/.test(t)) return 'ui';
  if (/agent|runtime|worker|daemon|service|server/.test(t)) return 'service';
  return 'module';
}

function parseMermaidToken(raw: string): { id: string; label: string } | null {
  const m = /^([A-Za-z0-9_.-]+)\s*(?:\(\[([^\]]+)\]\)|\[\(([^)]+)\)\]|\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?$/.exec(raw.trim());
  if (!m) return null;
  const rawLabel = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[1];
  return { id: m[1], label: rawLabel.replace(/^["']|["']$/g, '').trim() || m[1] };
}

function layoutBlueprint(
  nodeMap: Map<string, RawBlueprintNode>,
  edges: BlueprintEdge[],
  direction: 'LR' | 'TD',
  source: 'mermaid' | 'synthesized',
  mermaidSource: string
): BlueprintGraph {
  const ids = Array.from(nodeMap.keys());
  const inDeg = new Map<string, number>(ids.map((id) => [id, 0]));
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    out.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  const layerById = new Map<string, number>();
  const queue = ids.filter((id) => (inDeg.get(id) ?? 0) === 0);
  if (queue.length === 0 && ids.length > 0) queue.push(ids[0]);
  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);
    const l = layerById.get(curr) ?? 0;
    for (const next of out.get(curr) ?? []) {
      if ((layerById.get(next) ?? 0) < l + 1) layerById.set(next, l + 1);
      const rem = (inDeg.get(next) ?? 1) - 1;
      inDeg.set(next, rem);
      if (rem <= 0 && !visited.has(next)) queue.push(next);
    }
  }
  const byLayer = new Map<number, string[]>();
  for (const id of ids) {
    const l = layerById.get(id) ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(id);
    byLayer.set(l, list);
  }

  const nodes: BlueprintNode[] = [];
  let maxX = 460;
  let maxY = 260;
  Array.from(byLayer.keys()).sort((a, b) => a - b).forEach((lk, colIdx) => {
    (byLayer.get(lk) ?? []).forEach((id, rowIdx) => {
      const m = nodeMap.get(id)!;
      const x = direction === 'LR' ? BP_PAD_X + colIdx * (BP_W + BP_GAP_X) : BP_PAD_X + rowIdx * (BP_W + 32);
      const y = direction === 'LR' ? BP_PAD_Y + rowIdx * (BP_H + BP_GAP_Y) : BP_PAD_Y + colIdx * (BP_H + 54);
      nodes.push({
        id: m.id,
        label: m.label,
        group: m.group,
        kind: classifyBlueprintKind(m.id, m.label, m.group),
        layer: colIdx,
        row: rowIdx,
        x,
        y,
        width: BP_W,
        height: BP_H,
        fileHint: m.fileHint,
        activeAgentCount: m.activeAgentCount,
      });
      maxX = Math.max(maxX, x + BP_W + BP_PAD_X);
      maxY = Math.max(maxY, y + BP_H + BP_PAD_Y);
    });
  });

  const groupMap = new Map<string, BlueprintNode[]>();
  for (const n of nodes) {
    if (!n.group) continue;
    const list = groupMap.get(n.group) ?? [];
    list.push(n);
    groupMap.set(n.group, list);
  }
  const groups: BlueprintSubgraph[] = Array.from(groupMap.entries()).map(([label, members]) => {
    const minX = Math.min(...members.map((m) => m.x)) - 12;
    const minY = Math.min(...members.map((m) => m.y)) - 24;
    return {
      id: `group:${normToken(label).replace(/\s+/g, '-')}`,
      label,
      x: minX,
      y: minY,
      width: Math.max(...members.map((m) => m.x + m.width)) + 12 - minX,
      height: Math.max(...members.map((m) => m.y + m.height)) + 12 - minY,
    };
  });

  return { source, direction, nodes, edges, groups, mermaidSource, bounds: { width: maxX, height: maxY } };
}

export function parseMermaidArchitecture(mermaidText: string, activeAgents: readonly ModAgentItem[] = []): BlueprintGraph {
  const lines = mermaidText.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  let direction: 'LR' | 'TD' = 'LR';
  let currentGroup = '';
  const nodeMap = new Map<string, RawBlueprintNode>();
  const edges: BlueprintEdge[] = [];

  const ensureNode = (tok: { id: string; label: string }) => {
    const existing = nodeMap.get(tok.id);
    if (existing) {
      if (existing.label === existing.id && tok.label !== tok.id) existing.label = tok.label;
      if (!existing.group && currentGroup) existing.group = currentGroup;
      return;
    }
    const lower = `${tok.id} ${tok.label}`.toLowerCase();
    const activeAgentCount = activeAgents.filter(
      (a) => a.status === 'running' && (lower.includes(a.name.toLowerCase()) || (a.tool ? lower.includes(a.tool.toLowerCase()) : false))
    ).length;
    nodeMap.set(tok.id, { id: tok.id, label: tok.label, group: currentGroup || 'Architecture', activeAgentCount });
  };

  for (const line of lines) {
    const hdr = /^(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/i.exec(line);
    if (hdr) {
      direction = ['TD', 'TB', 'BT'].includes(hdr[1].toUpperCase()) ? 'TD' : 'LR';
      continue;
    }
    const sub = /^subgraph\s+(.+)$/i.exec(line);
    if (sub) {
      currentGroup = sub[1].replace(/^["']|["']$/g, '').trim();
      continue;
    }
    if (/^end$/i.test(line)) {
      currentGroup = '';
      continue;
    }
    const edgeMatch = /^(.+?)\s*(-->|-\.->|==>|--|---)\s*(?:\|([^|]+)\|\s*)?(.+)$/.exec(line);
    if (edgeMatch) {
      const from = parseMermaidToken(edgeMatch[1]);
      const to = parseMermaidToken(edgeMatch[4]);
      if (from && to) {
        ensureNode(from);
        ensureNode(to);
        edges.push({
          id: `bp:${from.id}->${to.id}:${edges.length}`,
          from: from.id,
          to: to.id,
          ...(edgeMatch[3]?.trim() ? { label: edgeMatch[3].trim() } : {}),
          dashed: edgeMatch[2] === '-.->',
        });
      }
      continue;
    }
    const standalone = parseMermaidToken(line);
    if (standalone) ensureNode(standalone);
  }
  return layoutBlueprint(nodeMap, edges, direction, 'mermaid', mermaidText);
}

export function buildArchitectureBlueprint(input: {
  mermaidSource?: string | null;
  specs?: readonly OddTaskSummaryDto[];
  gitSlice?: ModGitSlice | null;
  agents?: readonly ModAgentItem[];
}): BlueprintGraph {
  const trimmed = input.mermaidSource?.trim();
  if (trimmed) {
    const parsed = parseMermaidArchitecture(trimmed, input.agents ?? []);
    if (parsed.nodes.length > 0) return parsed;
  }

  const runningCount = (input.agents ?? []).filter((a) => a.status === 'running').length;
  const dirCounts = new Map<string, string[]>();
  for (const f of input.gitSlice?.modifiedFiles ?? []) {
    const segs = f.path.replace(/\\/g, '/').split('/').filter(Boolean);
    const bucket = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : segs[0] ?? 'workspace';
    const list = dirCounts.get(bucket) ?? [];
    list.push(f.path);
    dirCounts.set(bucket, list);
  }

  if (dirCounts.size < 2) {
    const fallback = [
      'flowchart LR',
      '  subgraph UI Surfaces',
      '    ui_shell[Instrument Shell]',
      '    plan_canvas[Plan DAG Canvas]',
      '  end',
      '  subgraph Host State & IPC',
      '    mod_host[ModHostContext Store]',
      '    shared_bus[Extension Shared Bus]',
      '  end',
      '  subgraph Native Workspace',
      '    odd_scanner[ODD Spec Scanner]',
      '    git_engine[Git Topology Engine]',
      '  end',
      '  odd_scanner -->|specs| mod_host',
      '  git_engine -->|branches| mod_host',
      '  mod_host --> ui_shell',
      '  ui_shell --> plan_canvas',
      '  plan_canvas -.->|intents| shared_bus',
    ].join('\n');
    return { ...parseMermaidArchitecture(fallback, input.agents ?? []), source: 'synthesized' };
  }

  const nodeMap = new Map<string, RawBlueprintNode>();
  const edges: BlueprintEdge[] = [];
  nodeMap.set('workspace_host', {
    id: 'workspace_host',
    label: input.gitSlice?.workspaceName || 'Workspace Host',
    group: 'Runtime Host',
    activeAgentCount: runningCount,
  });

  Array.from(dirCounts.entries()).slice(0, 6).forEach(([dir, files], idx) => {
    const id = `mod_${idx}_${dir.replace(/[^a-zA-Z0-9]/g, '_')}`;
    nodeMap.set(id, {
      id,
      label: dir,
      group: dir.startsWith('src-tauri') ? 'Native Backend' : 'Frontend Modules',
      fileHint: files[0],
      activeAgentCount: idx === 0 ? runningCount : 0,
    });
    edges.push({ id: `bp:host->${id}`, from: 'workspace_host', to: id, label: `${files.length} file${files.length === 1 ? '' : 's'}` });
  });

  const specs = input.specs ?? [];
  if (specs.length > 0) {
    nodeMap.set('odd_specs', {
      id: 'odd_specs',
      label: `ODD Plans (${specs.length})`,
      group: 'Specifications',
      fileHint: specs[0]?.relativePath,
      activeAgentCount: 0,
    });
    edges.push({ id: 'bp:specs->host', from: 'odd_specs', to: 'workspace_host', label: 'drives', dashed: true });
  }

  const mermaidLines = ['flowchart LR'];
  for (const n of nodeMap.values()) mermaidLines.push(`  ${n.id}[${n.label}]`);
  for (const e of edges) {
    const arrow = e.dashed ? '-.->' : '-->';
    mermaidLines.push(e.label ? `  ${e.from} ${arrow}|${e.label}| ${e.to}` : `  ${e.from} ${arrow} ${e.to}`);
  }
  return layoutBlueprint(nodeMap, edges, 'LR', 'synthesized', mermaidLines.join('\n'));
}

export function formatScopedNodeEditPrompt(
  node: Pick<BlueprintNode, 'id' | 'label'>,
  request: string
): string {
  return `Scoped architecture change on node ${node.label} (${node.id}): ${request.trim()}`;
}
