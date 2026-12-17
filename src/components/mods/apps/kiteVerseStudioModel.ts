import type {
  ModAgentItem,
  ModAskItem,
  ModMcpSlice,
  ModThreadItem,
} from '../../../lib/mods/modTypes';
import type { KiteCharacterV2State } from '../../../lib/pixelfx/kiteCharactersManifest.generated';

/**
 * 7-slot escalation states ordered from highest to lowest visual urgency.
 */
export type KiteVerseEscalationState =
  | 'urge'
  | 'blocked'
  | 'waiting'
  | 'working'
  | 'done'
  | 'idle'
  | 'snooze';

export const ESCALATION_ORDER: readonly KiteVerseEscalationState[] = [
  'urge',
  'blocked',
  'waiting',
  'working',
  'done',
  'idle',
  'snooze',
] as const;

export const ESCALATION_PRIORITY: Record<KiteVerseEscalationState, number> = {
  urge: 7,
  blocked: 6,
  waiting: 5,
  working: 4,
  done: 3,
  idle: 2,
  snooze: 1,
};

export type EscalationVisualTone = 'danger' | 'warn' | 'accent' | 'ok' | 'neutral';

export interface EscalationMeta {
  state: KiteVerseEscalationState;
  label: string;
  shortLabel: string;
  tone: EscalationVisualTone;
  pixelState: KiteCharacterV2State;
  priority: number;
}

export const ESCALATION_META: Record<KiteVerseEscalationState, EscalationMeta> = {
  urge: { state: 'urge', label: 'Urgent', shortLabel: 'Urge', tone: 'danger', pixelState: 'issue', priority: 7 },
  blocked: { state: 'blocked', label: 'Blocked', shortLabel: 'Blocked', tone: 'warn', pixelState: 'needs_you', priority: 6 },
  waiting: { state: 'waiting', label: 'Waiting', shortLabel: 'Wait', tone: 'warn', pixelState: 'waiting', priority: 5 },
  working: { state: 'working', label: 'Working', shortLabel: 'Work', tone: 'ok', pixelState: 'working', priority: 4 },
  done: { state: 'done', label: 'Completed', shortLabel: 'Done', tone: 'accent', pixelState: 'done', priority: 3 },
  idle: { state: 'idle', label: 'Idle', shortLabel: 'Idle', tone: 'neutral', pixelState: 'waiting', priority: 2 },
  snooze: { state: 'snooze', label: 'Snoozing', shortLabel: 'Zzz', tone: 'neutral', pixelState: 'retired', priority: 1 },
};

export const SNOOZE_THRESHOLD_MS = 15 * 60 * 1000;
export const AMBIENT_STRIP_BUS_KEY = 'kite-verse.ambient-strip';

export interface StudioInternStool {
  id: string;
  podId: string;
  agentId: string;
  parentId: string;
  name: string;
  role: string;
  state: KiteVerseEscalationState;
  graduating: boolean;
  tool: string | null;
  model: string | null;
  threadId: string | null;
  workspaceId: string | null;
  detail: string;
  dimmed: boolean;
  searchText: string;
}

export interface StudioCoordinatorDesk {
  id: string;
  podId: string;
  deskIndex: number;
  name: string;
  agentId?: string;
  threadId: string | null;
  threadTitle: string | null;
  askId?: string;
  askTitle?: string;
  state: KiteVerseEscalationState;
  monitorGlow: KiteVerseEscalationState;
  activeTool: string | null;
  activeFile: string | null;
  model: string | null;
  workspaceId: string | null;
  detail: string;
  interns: StudioInternStool[];
  dimmed: boolean;
  hasMatchingIntern: boolean;
  searchText: string;
}

export interface ServerRackTelemetry {
  totalServers: number;
  readyServers: number;
  errorServers: number;
  runningAgents: number;
  leds: Array<{ id: string; tone: EscalationVisualTone; active: boolean; label: string }>;
}

export interface AmbientCompanionActor {
  id: string;
  name: string;
  state: KiteVerseEscalationState;
  priority: number;
  isCoordinator: boolean;
  graduating: boolean;
  agentId?: string;
  threadId: string | null;
  speechBubble: string | null;
  xPct: number;
  showNameplate: boolean;
  dimmed: boolean;
}

export interface KiteVerseStudioModel {
  desks: StudioCoordinatorDesk[];
  stateCounts: Record<KiteVerseEscalationState, number>;
  totalSeats: number;
  matchingSeats: number;
  isFiltered: boolean;
  serverRack: ServerRackTelemetry;
  ambientActors: AmbientCompanionActor[];
}

export function compareEscalationState(
  a: KiteVerseEscalationState,
  b: KiteVerseEscalationState
): number {
  return ESCALATION_PRIORITY[b] - ESCALATION_PRIORITY[a];
}

export function highestEscalationState(
  a: KiteVerseEscalationState,
  b: KiteVerseEscalationState
): KiteVerseEscalationState {
  return ESCALATION_PRIORITY[a] >= ESCALATION_PRIORITY[b] ? a : b;
}

export function mapAskToEscalationState(ask: ModAskItem): KiteVerseEscalationState {
  if (ask.urgent || ask.kind === 'error') return 'urge';
  if (ask.kind === 'approval') return 'blocked';
  return 'waiting';
}

export function mapAgentToEscalationState(
  agent: ModAgentItem,
  matchedAsk?: ModAskItem | null
): KiteVerseEscalationState {
  let base: KiteVerseEscalationState;
  switch (agent.status) {
    case 'error':
      base = 'urge';
      break;
    case 'needs-you':
      base = 'blocked';
      break;
    case 'running':
      base = 'working';
      break;
    case 'completed':
      base = 'done';
      break;
    case 'idle':
    default:
      base =
        typeof agent.elapsedMs === 'number' && agent.elapsedMs >= SNOOZE_THRESHOLD_MS
          ? 'snooze'
          : 'idle';
      break;
  }

  if (matchedAsk) {
    return highestEscalationState(base, mapAskToEscalationState(matchedAsk));
  }
  return base;
}

export function mapThreadToEscalationState(
  thread: ModThreadItem,
  nowMs: number = Date.now()
): KiteVerseEscalationState {
  if (thread.status === 'error') return 'urge';
  if (thread.needsYou || thread.status === 'needs-you') return 'blocked';
  if (thread.status === 'running') return 'working';
  if (thread.status === 'completed') return 'done';
  if ((thread.unreadCount ?? 0) > 0) return 'waiting';
  if (typeof thread.updatedAtMs === 'number' && nowMs - thread.updatedAtMs >= SNOOZE_THRESHOLD_MS) {
    return 'snooze';
  }
  return 'idle';
}

export function inferInternRole(agent: ModAgentItem): string {
  const haystack = `${agent.name} ${agent.tool ?? ''}`.toLowerCase();
  if (/front|ui|css|react|design/.test(haystack)) return 'Frontend';
  if (/back|rust|ipc|db|api/.test(haystack)) return 'Backend';
  if (/sentinel|review|audit|qa|verify/.test(haystack)) return 'Sentinel';
  if (/test|spec|vitest|cargo/.test(haystack)) return 'Tester';
  if (/doc|readme|odd/.test(haystack)) return 'Docs';
  if (/search|research|track|scout|explore/.test(haystack)) return 'Scout';
  return 'Intern';
}

function splitToolAndFile(tool: string | null | undefined): {
  activeTool: string | null;
  activeFile: string | null;
} {
  if (!tool) return { activeTool: null, activeFile: null };
  const trimmed = tool.trim();
  if (!trimmed) return { activeTool: null, activeFile: null };
  const fileMatch = trimmed.match(/([A-Za-z0-9_.-]+\.(?:tsx?|jsx?|rs|css|json|md))/);
  if (fileMatch) {
    const file = fileMatch[1];
    const toolPart = trimmed.replace(fileMatch[0], '').replace(/[:\s()]+$/g, '').trim();
    return { activeTool: toolPart || 'edit', activeFile: file };
  }
  return { activeTool: trimmed, activeFile: null };
}

function buildSearchText(parts: Array<string | null | undefined>): string {
  return parts
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .join(' ')
    .toLowerCase();
}

export interface NameplateLayoutOptions {
  minGapPct?: number;
  edgeMarginPct?: number;
}

/**
 * Deterministic 1D horizontal slot solver for the 72px Ambient Companion Strip.
 * Distributes actors cleanly along [edgeMarginPct, 100 - edgeMarginPct] and computes
 * collision-free nameplate visibility in strict escalation priority order
 * (urge > blocked > waiting > working > done > idle > snooze).
 */
export function solveAmbientNameplateLayout(
  actors: ReadonlyArray<Omit<AmbientCompanionActor, 'xPct' | 'showNameplate'> & { xPct?: number }>,
  options: NameplateLayoutOptions = {}
): AmbientCompanionActor[] {
  if (actors.length === 0) return [];
  const edgeMarginPct = Math.max(4, Math.min(20, options.edgeMarginPct ?? 8));
  const minGapPct = Math.max(6, Math.min(30, options.minGapPct ?? 14));
  const usableSpan = Math.max(10, 100 - edgeMarginPct * 2);

  // 1. Assign deterministic horizontal slots
  const positioned = actors.map((actor, index) => {
    let xPct: number;
    if (typeof actor.xPct === 'number' && Number.isFinite(actor.xPct)) {
      xPct = Math.max(edgeMarginPct, Math.min(100 - edgeMarginPct, actor.xPct));
    } else if (actors.length === 1) {
      xPct = 50;
    } else {
      xPct = edgeMarginPct + (usableSpan * index) / (actors.length - 1);
    }
    return {
      ...actor,
      xPct: Math.round(xPct * 100) / 100,
      showNameplate: false,
    };
  });

  // 2. Resolve any exact/near-exact actor overlap deterministically
  const minActorGap = Math.min(6, usableSpan / Math.max(1, positioned.length));
  const byX = positioned.map((actor, idx) => ({ actor, idx })).sort((a, b) => a.actor.xPct - b.actor.xPct);
  for (let i = 1; i < byX.length; i += 1) {
    const prev = byX[i - 1].actor;
    const curr = byX[i].actor;
    if (curr.xPct - prev.xPct < minActorGap) {
      curr.xPct = Math.min(100 - edgeMarginPct, Math.round((prev.xPct + minActorGap) * 100) / 100);
    }
  }

  // 3. Assign nameplate visibility strictly by priority (highest priority wins collisions)
  const priorityOrder = positioned
    .map((actor, idx) => ({ actor, idx }))
    .sort((a, b) => {
      if (b.actor.priority !== a.actor.priority) return b.actor.priority - a.actor.priority;
      if (a.actor.isCoordinator !== b.actor.isCoordinator) return a.actor.isCoordinator ? -1 : 1;
      return a.idx - b.idx;
    });

  const acceptedPositions: number[] = [];
  for (const { actor } of priorityOrder) {
    if (actor.dimmed) {
      actor.showNameplate = false;
      continue;
    }
    const collides = acceptedPositions.some((pos) => Math.abs(pos - actor.xPct) < minGapPct);
    if (!collides) {
      actor.showNameplate = true;
      acceptedPositions.push(actor.xPct);
    } else {
      actor.showNameplate = false;
    }
  }

  return positioned;
}

export function buildServerRackTelemetry(
  mcp: ModMcpSlice | undefined,
  runningAgents: number
): ServerRackTelemetry {
  const totalServers = mcp?.totalCount ?? 0;
  const readyServers = mcp?.readyCount ?? 0;
  const errorServers = mcp?.errorCount ?? 0;
  const leds: ServerRackTelemetry['leds'] = [];

  for (let i = 0; i < 6; i += 1) {
    if (i < errorServers) {
      leds.push({ id: `led-${i}`, tone: 'danger', active: true, label: 'MCP error' });
    } else if (i < errorServers + readyServers) {
      leds.push({ id: `led-${i}`, tone: 'ok', active: true, label: 'MCP ready' });
    } else if (i < errorServers + readyServers + runningAgents) {
      leds.push({ id: `led-${i}`, tone: 'accent', active: true, label: 'Active run' });
    } else {
      leds.push({ id: `led-${i}`, tone: 'neutral', active: false, label: 'Standby' });
    }
  }

  return {
    totalServers,
    readyServers,
    errorServers,
    runningAgents,
    leds,
  };
}

export interface BuildStudioModelInput {
  agents: readonly ModAgentItem[];
  threads: readonly ModThreadItem[];
  asks: readonly ModAskItem[];
  mcp?: ModMcpSlice;
  workspaceName?: string;
  searchQuery?: string;
  stateFilter?: KiteVerseEscalationState | 'all';
  nowMs?: number;
}

export function buildKiteVerseStudioModel(input: BuildStudioModelInput): KiteVerseStudioModel {
  const {
    agents,
    threads,
    asks,
    mcp,
    workspaceName = '',
    searchQuery = '',
    stateFilter = 'all',
    nowMs = Date.now(),
  } = input;

  const threadById = new Map<string, ModThreadItem>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
  }

  const askByAgentId = new Map<string, ModAskItem>();
  const askByThreadId = new Map<string, ModAskItem>();
  const consumedAskIds = new Set<string>();
  for (const ask of asks) {
    if (ask.agentId) {
      const existing = askByAgentId.get(ask.agentId);
      if (
        !existing ||
        ESCALATION_PRIORITY[mapAskToEscalationState(ask)] >
          ESCALATION_PRIORITY[mapAskToEscalationState(existing)]
      ) {
        askByAgentId.set(ask.agentId, ask);
      }
    }
    if (ask.threadId) {
      const existing = askByThreadId.get(ask.threadId);
      if (
        !existing ||
        ESCALATION_PRIORITY[mapAskToEscalationState(ask)] >
          ESCALATION_PRIORITY[mapAskToEscalationState(existing)]
      ) {
        askByThreadId.set(ask.threadId, ask);
      }
    }
  }

  const agentIds = new Set(agents.map((a) => a.id));
  const coordinators: ModAgentItem[] = [];
  const childrenByParent = new Map<string, ModAgentItem[]>();

  for (const agent of agents) {
    if (agent.parentId && agentIds.has(agent.parentId)) {
      const bucket = childrenByParent.get(agent.parentId) ?? [];
      bucket.push(agent);
      childrenByParent.set(agent.parentId, bucket);
    } else {
      coordinators.push(agent);
    }
  }

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isFiltered = normalizedQuery.length > 0 || stateFilter !== 'all';

  const matchesFilters = (searchText: string, state: KiteVerseEscalationState): boolean => {
    if (stateFilter !== 'all' && state !== stateFilter) return false;
    if (normalizedQuery.length > 0 && !searchText.includes(normalizedQuery)) return false;
    return true;
  };

  const stateCounts: Record<KiteVerseEscalationState, number> = {
    urge: 0,
    blocked: 0,
    waiting: 0,
    working: 0,
    done: 0,
    idle: 0,
    snooze: 0,
  };

  const rawDesks: StudioCoordinatorDesk[] = coordinators.map((coord, idx) => {
    const matchedAsk =
      askByAgentId.get(coord.id) ??
      (coord.threadId ? askByThreadId.get(coord.threadId) : undefined) ??
      null;
    if (matchedAsk) consumedAskIds.add(matchedAsk.id);

    const thread = coord.threadId ? threadById.get(coord.threadId) ?? null : null;
    const coordState = mapAgentToEscalationState(coord, matchedAsk);
    stateCounts[coordState] += 1;

    const { activeTool, activeFile } = splitToolAndFile(coord.tool);
    const coordDetail =
      matchedAsk?.title ||
      [coord.model, coord.tool].filter(Boolean).join(' · ') ||
      thread?.title ||
      workspaceName ||
      'Standby';

    const rawChildren = childrenByParent.get(coord.id) ?? [];
    const interns: StudioInternStool[] = rawChildren
      .map((child) => {
        const childAsk = askByAgentId.get(child.id) ?? null;
        if (childAsk) consumedAskIds.add(childAsk.id);
        const childState = mapAgentToEscalationState(child, childAsk);
        stateCounts[childState] += 1;
        const role = inferInternRole(child);
        const childSearch = buildSearchText([
          child.name,
          role,
          child.tool,
          child.model,
          child.workspaceId,
          workspaceName,
          thread?.title,
          childAsk?.title,
        ]);
        const childMatches = matchesFilters(childSearch, childState);
        return {
          id: child.id,
          podId: `agent-${child.id}`,
          agentId: child.id,
          parentId: coord.id,
          name: child.name,
          role,
          state: childState,
          graduating: child.status === 'completed',
          tool: child.tool ?? null,
          model: child.model ?? null,
          threadId: child.threadId ?? coord.threadId ?? null,
          workspaceId: child.workspaceId ?? coord.workspaceId ?? null,
          detail: [role, child.tool, child.model].filter(Boolean).join(' · '),
          dimmed: isFiltered ? !childMatches : false,
          searchText: childSearch,
        };
      })
      .sort((a, b) => compareEscalationState(a.state, b.state));

    const coordSearch = buildSearchText([
      coord.name,
      thread?.title,
      coord.tool,
      activeTool,
      activeFile,
      coord.model,
      coord.workspaceId,
      workspaceName,
      matchedAsk?.title,
      matchedAsk?.summary,
    ]);
    const coordMatches = matchesFilters(coordSearch, coordState);
    const hasMatchingIntern = interns.some((intern) => !intern.dimmed);

    return {
      id: coord.id,
      podId: `agent-${coord.id}`,
      deskIndex: idx + 1,
      name: coord.name,
      agentId: coord.id,
      threadId: coord.threadId ?? matchedAsk?.threadId ?? null,
      threadTitle: thread?.title ?? matchedAsk?.threadTitle ?? null,
      askId: matchedAsk?.id,
      askTitle: matchedAsk?.title,
      state: coordState,
      monitorGlow: coordState,
      activeTool,
      activeFile,
      model: coord.model ?? null,
      workspaceId: coord.workspaceId ?? thread?.workspaceId ?? null,
      detail: coordDetail,
      interns,
      dimmed: isFiltered ? !coordMatches : false,
      hasMatchingIntern,
      searchText: coordSearch,
    };
  });

  // Attach any unconsumed asks as standalone alert desks so approvals are always visible
  for (const ask of asks) {
    if (consumedAskIds.has(ask.id)) continue;
    const askState = mapAskToEscalationState(ask);
    stateCounts[askState] += 1;
    const thread = ask.threadId ? threadById.get(ask.threadId) ?? null : null;
    const askSearch = buildSearchText([
      ask.title,
      ask.summary,
      ask.threadTitle,
      thread?.title,
      ask.workspaceId,
      workspaceName,
    ]);
    const askMatches = matchesFilters(askSearch, askState);
    rawDesks.push({
      id: `ask-${ask.id}`,
      podId: `ask-${ask.id}`,
      deskIndex: rawDesks.length + 1,
      name: ask.title,
      agentId: ask.agentId ?? undefined,
      threadId: ask.threadId,
      threadTitle: ask.threadTitle ?? thread?.title ?? null,
      askId: ask.id,
      askTitle: ask.title,
      state: askState,
      monitorGlow: askState,
      activeTool: ask.kind,
      activeFile: null,
      model: null,
      workspaceId: ask.workspaceId ?? null,
      detail: ask.summary || ask.threadTitle || 'Awaiting response',
      interns: [],
      dimmed: isFiltered ? !askMatches : false,
      hasMatchingIntern: false,
      searchText: askSearch,
    });
  }

  // If no agents and no asks, surface active threads as lightweight desks if any are running/needs-you
  if (rawDesks.length === 0 && threads.length > 0) {
    for (const thread of threads.slice(0, 6)) {
      const tState = mapThreadToEscalationState(thread, nowMs);
      stateCounts[tState] += 1;
      const tSearch = buildSearchText([thread.title, thread.workspaceId, workspaceName]);
      const tMatches = matchesFilters(tSearch, tState);
      rawDesks.push({
        id: `thread-${thread.id}`,
        podId: `thread-${thread.id}`,
        deskIndex: rawDesks.length + 1,
        name: thread.title,
        threadId: thread.id,
        threadTitle: thread.title,
        state: tState,
        monitorGlow: tState,
        activeTool: null,
        activeFile: null,
        model: null,
        workspaceId: thread.workspaceId ?? null,
        detail: thread.title,
        interns: [],
        dimmed: isFiltered ? !tMatches : false,
        hasMatchingIntern: false,
        searchText: tSearch,
      });
    }
  }

  // Deterministic ordering: highest escalation priority first, then original deskIndex
  const desks = rawDesks
    .sort((a, b) => {
      const cmp = compareEscalationState(a.state, b.state);
      if (cmp !== 0) return cmp;
      return a.deskIndex - b.deskIndex;
    })
    .map((desk, index) => ({ ...desk, deskIndex: index + 1 }));

  let totalSeats = 0;
  let matchingSeats = 0;
  const rawActors: Array<Omit<AmbientCompanionActor, 'xPct' | 'showNameplate'>> = [];

  for (const desk of desks) {
    totalSeats += 1;
    if (!desk.dimmed) matchingSeats += 1;
    rawActors.push({
      id: desk.id,
      name: desk.name,
      state: desk.state,
      priority: ESCALATION_PRIORITY[desk.state],
      isCoordinator: true,
      graduating: desk.state === 'done',
      agentId: desk.agentId,
      threadId: desk.threadId,
      speechBubble:
        desk.state === 'urge'
          ? desk.askTitle || 'Urgent!'
          : desk.state === 'blocked'
            ? desk.askTitle || 'Needs you'
            : null,
      dimmed: desk.dimmed,
    });
    for (const intern of desk.interns) {
      totalSeats += 1;
      if (!intern.dimmed) matchingSeats += 1;
      rawActors.push({
        id: intern.id,
        name: intern.name,
        state: intern.state,
        priority: ESCALATION_PRIORITY[intern.state],
        isCoordinator: false,
        graduating: intern.graduating,
        agentId: intern.agentId,
        threadId: intern.threadId,
        speechBubble:
          intern.state === 'urge'
            ? 'Error!'
            : intern.state === 'blocked'
              ? 'Blocked'
              : null,
        dimmed: intern.dimmed,
      });
    }
  }

  const runningAgents = agents.filter((a) => a.status === 'running').length;
  const serverRack = buildServerRackTelemetry(mcp, runningAgents);
  const ambientActors = solveAmbientNameplateLayout(rawActors);

  return {
    desks,
    stateCounts,
    totalSeats,
    matchingSeats,
    isFiltered,
    serverRack,
    ambientActors,
  };
}

export type StudioZoneId = 'command' | 'lab' | 'review' | 'lounge';
export type PodTone = 'running' | 'attention' | 'idle' | 'command';

export interface StudioPod {
  id: string;
  label: string;
  tone: PodTone;
  detail: string;
  agentId?: string;
  threadId?: string | null;
  askId?: string;
  agentStatus?: string;
  escalation?: KiteVerseEscalationState;
  dimmed?: boolean;
}

export interface StudioZoneModel {
  id: StudioZoneId;
  title: string;
  count: number;
  overflow: number;
  tone: PodTone;
  pods: StudioPod[];
  metricSummary: string;
}

export interface StudioZonesSummary {
  runningCount: number;
  needsYouCount: number;
  waitingCount: number;
  threadsCount: number;
  isStandby: boolean;
  zones: StudioZoneModel[];
}

const MAX_VISIBLE_PODS = 6;

function buildFallbackPods(
  prefix: string,
  count: number,
  tone: PodTone,
  roleLabel: string,
  detail: string
) {
  const safeCount = Math.max(0, count);
  const visible = Math.min(MAX_VISIBLE_PODS, safeCount);
  const pods: StudioPod[] = Array.from({ length: visible }, (_, idx) => ({
    id: `${prefix}-${idx + 1}`,
    label: `${roleLabel} #${idx + 1}`,
    tone,
    detail,
  }));
  return { pods, overflow: Math.max(0, safeCount - visible) };
}

export interface BuildZonesInput {
  liveAgents: readonly ModAgentItem[];
  liveAsks: readonly ModAskItem[];
  liveThreadsCount: number;
  agentsRunningCount: number;
  agentsNeedsYouCount: number;
  agentsTotalCount: number;
  threadsTotalCount: number;
  workspaceLabel: string;
  threadLabel: string;
  normalizedQuery: string;
  t: (key: never, vars?: Record<string, string | number>) => string;
}

export function buildKiteVerseZones(input: BuildZonesInput): StudioZonesSummary {
  const {
    liveAgents, liveAsks, liveThreadsCount, agentsRunningCount, agentsNeedsYouCount,
    agentsTotalCount, threadsTotalCount, workspaceLabel, threadLabel, normalizedQuery, t,
  } = input;

  const hasLiveRecords = liveAgents.length > 0 || liveAsks.length > 0;
  const dimPod = (label: string, detail: string): boolean =>
    Boolean(normalizedQuery) && !`${label} ${detail} ${workspaceLabel}`.toLowerCase().includes(normalizedQuery);

  const makeZone = (
    id: StudioZoneId, titleKey: string, count: number, overflow: number,
    tone: PodTone, pods: StudioPod[], summaryKey: string, summaryCount: number
  ): StudioZoneModel => ({
    id, title: t(titleKey as never), count, overflow, tone, pods,
    metricSummary: t(summaryKey as never, { count: summaryCount }),
  });

  if (hasLiveRecords) {
    const runningAgents = liveAgents.filter((a) => a.status === 'running');
    const attentionAgents = liveAgents.filter((a) => a.status === 'needs-you' || a.status === 'error');
    const idleAgents = liveAgents.filter((a) => a.status === 'idle' || a.status === 'completed');

    const labAll: StudioPod[] = runningAgents.map((agent) => {
      const detail = [agent.model, agent.tool].filter(Boolean).join(' · ') || t('kvRunningInWorkspace' as never, { workspace: workspaceLabel });
      return { id: `agent-${agent.id}`, label: agent.name, tone: 'running', detail, agentId: agent.id, threadId: agent.threadId ?? null, escalation: 'working', dimmed: dimPod(agent.name, detail) };
    });

    const askAgentIds = new Set(liveAsks.map((ask) => ask.agentId).filter(Boolean));
    const reviewAll: StudioPod[] = [
      ...liveAsks.map<StudioPod>((ask) => {
        const detail = ask.threadTitle || ask.summary || t('kvAwaitingApproval' as never);
        return { id: `ask-${ask.id}`, label: ask.title, tone: 'attention', detail, agentId: ask.agentId ?? undefined, threadId: ask.threadId, askId: ask.id, escalation: ask.urgent || ask.kind === 'error' ? 'urge' : 'blocked', dimmed: dimPod(ask.title, detail) };
      }),
      ...attentionAgents.filter((a) => !askAgentIds.has(a.id)).map<StudioPod>((agent) => {
        const detail = agent.tool || agent.model || t('kvNeedsAttention' as never);
        return { id: `agent-${agent.id}`, label: agent.name, tone: 'attention', detail, agentId: agent.id, threadId: agent.threadId ?? null, agentStatus: agent.status, escalation: agent.status === 'error' ? 'urge' : 'blocked', dimmed: dimPod(agent.name, detail) };
      }),
    ];

    const loungeAll: StudioPod[] = idleAgents.map((agent) => {
      const detail = agent.model || t('kvReadyForTasks' as never);
      return { id: `agent-${agent.id}`, label: agent.name, tone: 'idle', detail, agentId: agent.id, threadId: agent.threadId ?? null, escalation: agent.status === 'completed' ? 'done' : 'idle', dimmed: dimPod(agent.name, detail) };
    });

    const coordinators = liveAgents.filter((a) => !a.parentId);
    const tCount = Math.max(liveThreadsCount, threadsTotalCount);
    const commandPods: StudioPod[] = coordinators.length > 0
      ? coordinators.slice(0, MAX_VISIBLE_PODS).map((agent) => {
          const detail = t('kvThreadsDetail' as never, { count: tCount, target: agent.model || threadLabel });
          return { id: `coord-${agent.id}`, label: agent.name, tone: 'command', detail, agentId: agent.id, threadId: agent.threadId ?? null, dimmed: dimPod(agent.name, detail) };
        })
      : tCount > 0
        ? [{ id: 'command-core', label: t('kvCoordinator' as never), tone: 'command', detail: t('kvThreadsDetail' as never, { count: tCount, target: threadLabel }) }]
        : [];

    const commandCount = coordinators.length > 0 ? coordinators.length : commandPods.length;
    return {
      runningCount: labAll.length, needsYouCount: reviewAll.length, waitingCount: loungeAll.length,
      threadsCount: tCount, isStandby: false,
      zones: [
        makeZone('command', 'kvZoneCommand', commandCount, Math.max(0, coordinators.length - MAX_VISIBLE_PODS), 'command', commandPods, 'kvMetricCommand', tCount),
        makeZone('lab', 'kvZoneLab', labAll.length, Math.max(0, labAll.length - MAX_VISIBLE_PODS), 'running', labAll.slice(0, MAX_VISIBLE_PODS), labAll.length === 1 ? 'kvMetricLabOne' : 'kvMetricLabMany', labAll.length),
        makeZone('review', 'kvZoneReview', reviewAll.length, Math.max(0, reviewAll.length - MAX_VISIBLE_PODS), 'attention', reviewAll.slice(0, MAX_VISIBLE_PODS), reviewAll.length === 1 ? 'kvMetricReviewAlertOne' : 'kvMetricReviewAlertMany', reviewAll.length),
        makeZone('lounge', 'kvZoneLounge', loungeAll.length, Math.max(0, loungeAll.length - MAX_VISIBLE_PODS), 'idle', loungeAll.slice(0, MAX_VISIBLE_PODS), loungeAll.length === 1 ? 'kvMetricLoungeOne' : 'kvMetricLoungeMany', loungeAll.length),
      ],
    };
  }

  const rCount = Math.max(0, agentsRunningCount);
  const nCount = Math.max(0, agentsNeedsYouCount);
  const wCount = Math.max(0, agentsTotalCount - rCount - nCount);
  const labPods = buildFallbackPods('lab', rCount, 'running', t('kvFallbackActiveAgent' as never), t('kvRunningInWorkspace' as never, { workspace: workspaceLabel }));
  const reviewPods = buildFallbackPods('review', nCount, 'attention', t('kvFallbackInReview' as never), t('kvFallbackReviewDetail' as never));
  const loungePods = buildFallbackPods('lounge', wCount, 'idle', t('kvFallbackIdle' as never), t('kvFallbackLoungeDetail' as never));
  const commandPods: StudioPod[] = threadsTotalCount > 0
    ? [{ id: 'command-core', label: t('kvCoordinator' as never), tone: 'command', detail: t('kvThreadsDetail' as never, { count: threadsTotalCount, target: threadLabel }) }]
    : [];

  return {
    runningCount: rCount, needsYouCount: nCount, waitingCount: wCount,
    threadsCount: threadsTotalCount, isStandby: agentsTotalCount === 0,
    zones: [
      makeZone('command', 'kvZoneCommand', commandPods.length, 0, 'command', commandPods, 'kvMetricCommand', threadsTotalCount),
      makeZone('lab', 'kvZoneLab', rCount, labPods.overflow, 'running', labPods.pods, rCount === 1 ? 'kvMetricLabOne' : 'kvMetricLabMany', rCount),
      makeZone('review', 'kvZoneReview', nCount, reviewPods.overflow, 'attention', reviewPods.pods, nCount === 1 ? 'kvMetricReviewAgentOne' : 'kvMetricReviewAgentMany', nCount),
      makeZone('lounge', 'kvZoneLounge', wCount, loungePods.overflow, 'idle', loungePods.pods, wCount === 1 ? 'kvMetricLoungeOne' : 'kvMetricLoungeMany', wCount),
    ],
  };
}
