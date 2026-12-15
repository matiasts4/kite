// Kite Code — Automatic Existing-Thread Recent-Turn Context Hydrator
// Compactly inspects recent turns, pending approvals/questions, active/failed tools, and subagent state
// of focused, bound, or referenced existing threads so Argos never loses prior recommendations or state.

import * as ipc from '../../ipc';
import type { CompactThreadInspection } from '../../ipc/chat';
import type {
  ThreadRecentContextSnapshot,
  ThreadRecentContextTurn,
  TurnContext,
} from '../contract';
import { ARGOS_DIRECTOR_SESSION_KEY } from '../voice/voiceSessionStore';
import type { LiveStageSnapshot } from './stageSnapshot';
import { searchWorkspaceThreads, stripAccentsAndPunct } from './threadSearch';

export const DEFAULT_HYDRATE_MAX_TURNS = 6;
export const DEFAULT_HYDRATE_MAX_TURN_CHARS = 1200;
export const THREAD_CONTEXT_FETCH_TIMEOUT_MS = 600;
export const THREAD_CONTEXT_CACHE_TTL_MS = 4000;

const DEICTIC_THREAD_ALIASES = new Set([
  'active',
  'current',
  'actual',
  'este',
  'ese',
  'abierto',
  'enfocado',
  'selected',
  'focused',
]);

const DEICTIC_EXISTING_THREAD_RE =
  /\b(?:este\s+(?:hilo|thread|chat)|ese\s+(?:hilo|thread|chat)|(?:el\s+)?(?:hilo|thread|chat)\s+(?:actual|abierto|activo|en\s+foco|seleccionado)|lo\s+que\s+(?:recomend[oó]|propuso|dijo|respondi[oó]|sugiri[oó])|esas?\s+recomendaci(?:[oó]n|ones)|la\s+(?:primera|segunda|tercera|cuarta|opci[oó]n|recomendaci[oó]n)(?:\s+(?:\d+|[a-d]))?|(?:inyecta|responde(?:le)?|dile|m[aá]ndale|sigue|contin[uú]a|aplica)\s+(?:ah[ií]|ac[aá]|en\s+este|con\s+eso|con\s+la\s+recomendaci[oó]n|las?\s+recomendaci(?:[oó]n|ones)))\b/i;

const EXPLICIT_THREAD_REF_PATTERNS: readonly RegExp[] = [
  /(?:en\s+el|al|del|en\s+ese|en\s+este|sobre\s+el|revisa\s+el|inspecciona\s+el|mira\s+el|responde(?:le)?\s+al|dile\s+al|m[aá]ndale\s+al|inyecta\s+en\s+el|contin[uú]a\s+(?:en\s+)?el|sigue\s+en\s+el|qu[eé]\s+(?:recomend[oó]|dijo|pas[oó]|propuso|respondi[oó])\s+(?:en\s+)?el)\s+(?:hilo|thread|chat)\s+(?:de\s+|sobre\s+|llamado\s+|titulado\s+)?([a-z0-9_áéíóúñ-]+(?:\s+[a-z0-9_áéíóúñ-]+){0,4})/i,
  /\b(?:hilo|thread|chat)\s+(?:de\s+|sobre\s+|llamado\s+|titulado\s+)([a-z0-9_áéíóúñ-]+(?:\s+[a-z0-9_áéíóúñ-]+){0,4})/i,
];

const THREAD_QUERY_TAIL_STOP_RE =
  /\b(?:que|para|y|pero|donde|cuando|con\s+la|con\s+el|con\s+lo|aplica|aplique|haz|haga|sigue|siga|contin[uú]a|contin[uú]e|implementa|implemente|ejecuta|ejecute|usa|use|responde|responda|la\s+opci[oó]n|la\s+recomendaci[oó]n)\b.*$/i;

const QUERY_STOP_WORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'de',
  'del',
  'al',
  'en',
  'con',
  'por',
  'para',
  'sobre',
  'este',
  'ese',
  'actual',
  'abierto',
  'activo',
  'hilo',
  'thread',
  'chat',
  'que',
  'como',
  'cual',
  'donde',
]);

interface CachedThreadContextEntry {
  snapshot: ThreadRecentContextSnapshot;
  cachedAt: number;
}

const threadContextCache = new Map<string, CachedThreadContextEntry>();
let invalidationListenerWired = false;

function ensureInvalidationListener(): void {
  if (invalidationListenerWired || typeof window === 'undefined') return;
  invalidationListenerWired = true;
  window.addEventListener('kite:threads-changed', () => {
    threadContextCache.clear();
  });
}

export function resetThreadContextHydratorCacheForTests(): void {
  threadContextCache.clear();
}

export function invalidateThreadContextCache(threadId?: string): void {
  if (threadId) {
    threadContextCache.delete(threadId.trim());
  } else {
    threadContextCache.clear();
  }
}

export function isDeicticThreadAlias(threadId?: string | null): boolean {
  const clean = (threadId || '').trim().toLowerCase();
  return Boolean(clean && DEICTIC_THREAD_ALIASES.has(clean));
}

export function isRealPersistentThreadId(threadId?: string | null): boolean {
  const clean = (threadId || '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (
    lower === 'new' ||
    lower === ARGOS_DIRECTOR_SESSION_KEY.toLowerCase() ||
    lower.startsWith('voice-') ||
    lower.startsWith('companion-') ||
    DEICTIC_THREAD_ALIASES.has(lower)
  ) {
    return false;
  }
  return true;
}

export function resolveActiveScreenThreadId(
  boundThreadId?: string | null,
  stage?: Pick<LiveStageSnapshot, 'focusedThreadId' | 'selectedThreadId'> | null
): { threadId: string; source: 'bound' | 'stage' } | null {
  if (isRealPersistentThreadId(boundThreadId)) {
    return { threadId: boundThreadId!.trim(), source: 'bound' };
  }
  const focused = stage?.focusedThreadId?.trim();
  if (isRealPersistentThreadId(focused)) {
    return { threadId: focused!, source: 'stage' };
  }
  const selected = stage?.selectedThreadId?.trim();
  if (isRealPersistentThreadId(selected)) {
    return { threadId: selected!, source: 'stage' };
  }
  return null;
}

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

function clampInline(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, Math.max(0, maxChars));
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function clampMultiline(raw: unknown, maxChars: number): string {
  if (typeof raw !== 'string') return '';
  const normalized = raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxChars) return normalized;
  if (maxChars <= 1) return normalized.slice(0, Math.max(0, maxChars));
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function withBoundedTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    promise.then(
      (value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    );
  });
}

function summarizePendingApproval(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const text = clampInline(
    obj.reason || obj.title || obj.toolName || obj.command || 'acción pendiente de aprobación',
    180
  );
  return text || undefined;
}

function summarizePendingUserInput(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const firstQuestion =
    Array.isArray(obj.questions) && obj.questions.length > 0 && typeof obj.questions[0] === 'object'
      ? (obj.questions[0] as Record<string, unknown>)
      : null;
  const text = clampInline(
    obj.question ||
      firstQuestion?.question ||
      firstQuestion?.header ||
      obj.title ||
      'respuesta pendiente del usuario',
    180
  );
  return text || undefined;
}

export function buildSnapshotFromCompactInspection(
  compact: CompactThreadInspection,
  source: ThreadRecentContextSnapshot['source'],
  maxTurnChars: number = DEFAULT_HYDRATE_MAX_TURN_CHARS,
  inspectedAt: number = Date.now()
): ThreadRecentContextSnapshot | null {
  if (!compact || !compact.ok || !compact.threadId) return null;

  const recentTurns: ThreadRecentContextTurn[] = Array.isArray(compact.recentTurns)
    ? compact.recentTurns
        .filter(
          (t) =>
            t &&
            (t.role === 'user' || t.role === 'assistant') &&
            typeof t.text === 'string' &&
            t.text.trim().length > 0
        )
        .map((t) => ({
          ...(typeof t.id === 'string' && t.id.trim() ? { id: t.id.trim() } : {}),
          role: t.role as 'user' | 'assistant',
          text: clampMultiline(t.text, maxTurnChars),
          ...(t.timestamp !== undefined ? { timestamp: t.timestamp } : {}),
        }))
    : [];

  let lastAssistantItemId: string | null =
    typeof compact.lastAssistantItemId === 'string' && compact.lastAssistantItemId.trim()
      ? compact.lastAssistantItemId.trim()
      : null;
  if (!lastAssistantItemId) {
    for (let i = recentTurns.length - 1; i >= 0; i -= 1) {
      if (recentTurns[i].role === 'assistant' && recentTurns[i].id) {
        lastAssistantItemId = recentTurns[i].id!;
        break;
      }
    }
  }

  const pendingApprovalSummary = summarizePendingApproval(compact.pendingApproval);
  const pendingUserInputSummary = summarizePendingUserInput(compact.pendingUserInput);

  const failedTools = Array.isArray(compact.failedTools)
    ? compact.failedTools
        .slice(-4)
        .map((ft) => ({
          name: clampInline(ft.name || 'tool', 48) || 'tool',
          error: clampInline(ft.error || ft.summary || 'error', 180) || 'error',
        }))
    : [];

  const activeTools = Array.isArray(compact.activeTools)
    ? compact.activeTools
        .slice(-4)
        .map((at) => ({
          name: clampInline(at.name || 'tool', 48) || 'tool',
          status: clampInline(at.status || 'running', 28) || 'running',
          ...(at.summary ? { summary: clampInline(at.summary, 140) } : {}),
        }))
    : [];

  const subagentRuns = Array.isArray(compact.subagentRuns)
    ? compact.subagentRuns
        .slice(-4)
        .map((sr) => ({
          role: clampInline(sr.role || 'subagent', 40) || 'subagent',
          status: clampInline(sr.status || 'unknown', 28) || 'unknown',
          ...(sr.summary ? { summary: clampInline(sr.summary, 140) } : {}),
          ...(typeof sr.changedFilesCount === 'number'
            ? { changedFilesCount: sr.changedFilesCount }
            : {}),
        }))
    : [];

  return {
    threadId: compact.threadId,
    title: clampInline(compact.title || 'Hilo', 96) || 'Hilo',
    status: clampInline(compact.status || 'idle', 32) || 'idle',
    ...(compact.provider ? { provider: compact.provider } : {}),
    ...(compact.model !== undefined ? { model: compact.model } : {}),
    ...(compact.workspaceId !== undefined ? { workspaceId: compact.workspaceId } : {}),
    needsYou: Boolean(
      compact.needsYou ||
        pendingApprovalSummary ||
        pendingUserInputSummary ||
        compact.status === 'pendingApproval' ||
        compact.status === 'waiting'
    ),
    ...(pendingApprovalSummary ? { pendingApprovalSummary } : {}),
    ...(pendingUserInputSummary ? { pendingUserInputSummary } : {}),
    ...(failedTools.length > 0 ? { failedTools } : {}),
    ...(activeTools.length > 0 ? { activeTools } : {}),
    ...(subagentRuns.length > 0 ? { subagentRuns } : {}),
    recentTurns,
    lastAssistantItemId,
    source,
    inspectedAt,
  };
}

function buildSnapshotFromLoadedThread(
  threadId: string,
  rawThread: unknown,
  source: ThreadRecentContextSnapshot['source'],
  maxTurns: number,
  maxTurnChars: number,
  includeTools: boolean,
  includeSubagents: boolean
): ThreadRecentContextSnapshot | null {
  if (!rawThread || typeof rawThread !== 'object') return null;
  const doc = rawThread as Record<string, unknown>;
  const items = Array.isArray(doc.items) ? (doc.items as Array<Record<string, unknown>>) : [];
  if (items.length === 0 && !doc.title && !doc.status) return null;

  let lastAssistantItemId: string | null = null;
  const allTurns: ThreadRecentContextTurn[] = [];
  for (const item of items) {
    if (!item || item.internalDispatch) continue;
    const rawRole = String(item.kind ?? item.role ?? '');
    if (rawRole !== 'user' && rawRole !== 'assistant') continue;
    const rawText = typeof item.text === 'string' ? item.text : typeof item.content === 'string' ? item.content : '';
    const text = clampMultiline(rawText, maxTurnChars);
    if (!text) continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : undefined;
    if (rawRole === 'assistant' && id) {
      lastAssistantItemId = id;
    }
    allTurns.push({
      ...(id ? { id } : {}),
      role: rawRole,
      text,
    });
  }

  const recentTurns = allTurns.slice(-maxTurns);
  const failedTools = includeTools
    ? items
        .filter((it) => {
          const kind = String(it.kind ?? '');
          const st = String(it.status ?? '');
          return kind === 'error' || st === 'failed' || st === 'error' || Boolean(it.error);
        })
        .slice(-4)
        .map((it) => ({
          name: clampInline(it.toolName ?? it.name ?? it.title ?? 'tool', 48) || 'tool',
          error: clampInline(it.error ?? it.errorMessage ?? it.summary ?? it.text ?? 'error', 180) || 'error',
        }))
    : [];

  const activeTools = includeTools
    ? items
        .filter((it) => {
          const st = String(it.status ?? '');
          return st === 'running' || st === 'pending' || st === 'waiting' || st === 'streaming';
        })
        .slice(-4)
        .map((it) => ({
          name: clampInline(it.toolName ?? it.name ?? it.title ?? 'tool', 48) || 'tool',
          status: clampInline(it.status ?? 'running', 28) || 'running',
          ...(it.summary || it.title
            ? { summary: clampInline(it.summary ?? it.title, 140) }
            : {}),
        }))
    : [];

  const rawRuns = Array.isArray(doc.subagentRuns) ? (doc.subagentRuns as Array<Record<string, unknown>>) : [];
  const subagentRuns = includeSubagents
    ? rawRuns.slice(-4).map((r) => ({
        role: clampInline(r.role ?? 'subagent', 40) || 'subagent',
        status: clampInline(r.status ?? 'unknown', 28) || 'unknown',
        ...(r.summary || r.findingsSummary || r.prompt
          ? { summary: clampInline(r.summary ?? r.findingsSummary ?? r.prompt, 140) }
          : {}),
        ...(typeof r.changedFilesCount === 'number'
          ? { changedFilesCount: r.changedFilesCount }
          : {}),
      }))
    : [];

  const status = clampInline(doc.status ?? 'idle', 32) || 'idle';
  const pendingApprovalSummary = summarizePendingApproval(doc.pendingApproval);
  const pendingUserInputSummary = summarizePendingUserInput(doc.pendingUserInput);

  return {
    threadId,
    title: clampInline(doc.title ?? 'Hilo', 96) || 'Hilo',
    status,
    ...(typeof doc.provider === 'string' && doc.provider ? { provider: doc.provider } : {}),
    ...(typeof doc.model === 'string' ? { model: doc.model } : {}),
    ...(typeof doc.workspaceId === 'string' ? { workspaceId: doc.workspaceId } : {}),
    needsYou: Boolean(
      pendingApprovalSummary ||
        pendingUserInputSummary ||
        status === 'pendingApproval' ||
        status === 'waiting'
    ),
    ...(pendingApprovalSummary ? { pendingApprovalSummary } : {}),
    ...(pendingUserInputSummary ? { pendingUserInputSummary } : {}),
    ...(failedTools.length > 0 ? { failedTools } : {}),
    ...(activeTools.length > 0 ? { activeTools } : {}),
    ...(subagentRuns.length > 0 ? { subagentRuns } : {}),
    recentTurns,
    lastAssistantItemId,
    source,
    inspectedAt: Date.now(),
  };
}

export interface InspectThreadRecentContextOptions {
  source?: ThreadRecentContextSnapshot['source'];
  maxTurns?: number;
  maxTurnChars?: number;
  includeTools?: boolean;
  includeSubagents?: boolean;
  timeoutMs?: number;
  forceRefresh?: boolean;
}

/**
 * Inspects an existing thread's latest turns and live state using compact Rust IPC when available,
 * with a clean `loadChatThread` fallback and short TTL caching.
 */
export async function inspectThreadRecentContext(
  threadId: string | null | undefined,
  options: InspectThreadRecentContextOptions = {}
): Promise<ThreadRecentContextSnapshot | null> {
  ensureInvalidationListener();
  const cleanId = (threadId || '').trim();
  if (!isRealPersistentThreadId(cleanId)) return null;

  const source = options.source ?? 'referenced';
  const maxTurns = Math.max(1, Math.min(12, options.maxTurns ?? DEFAULT_HYDRATE_MAX_TURNS));
  const maxTurnChars = Math.max(200, Math.min(1600, options.maxTurnChars ?? DEFAULT_HYDRATE_MAX_TURN_CHARS));
  const includeTools = options.includeTools !== false;
  const includeSubagents = options.includeSubagents !== false;
  const timeoutMs = options.timeoutMs ?? THREAD_CONTEXT_FETCH_TIMEOUT_MS;

  const now = Date.now();
  if (!options.forceRefresh) {
    const cached = threadContextCache.get(cleanId);
    if (cached && now - cached.cachedAt < THREAD_CONTEXT_CACHE_TTL_MS) {
      return cached.snapshot.source === source
        ? cached.snapshot
        : { ...cached.snapshot, source };
    }
  }

  let snapshot: ThreadRecentContextSnapshot | null = null;
  if (hasTauriRuntime() && typeof ipc.inspectChatThreadCompact === 'function') {
    const compact = await withBoundedTimeout(
      ipc
        .inspectChatThreadCompact({
          threadId: cleanId,
          maxTurns,
          maxTurnChars,
          includeTools,
          includeSubagents,
        })
        .catch(() => null),
      timeoutMs
    );
    if (compact && compact.ok) {
      snapshot = buildSnapshotFromCompactInspection(compact, source, maxTurnChars, now);
    }
  }

  if (!snapshot && typeof ipc.loadChatThread === 'function') {
    const loaded = await withBoundedTimeout(
      ipc.loadChatThread(cleanId).catch(() => null),
      timeoutMs
    );
    if (loaded) {
      snapshot = buildSnapshotFromLoadedThread(
        cleanId,
        loaded,
        source,
        maxTurns,
        maxTurnChars,
        includeTools,
        includeSubagents
      );
    }
  }

  if (snapshot) {
    threadContextCache.set(cleanId, { snapshot, cachedAt: Date.now() });
    if (threadContextCache.size > 24) {
      const oldestKey = threadContextCache.keys().next().value;
      if (oldestKey) threadContextCache.delete(oldestKey);
    }
  }

  return snapshot;
}

function extractExplicitThreadTopicQuery(input: string): string | null {
  for (const pattern of EXPLICIT_THREAD_REF_PATTERNS) {
    const match = pattern.exec(input);
    if (!match?.[1]) continue;
    const cleaned = match[1]
      .replace(THREAD_QUERY_TAIL_STOP_RE, '')
      .replace(/^[\s"'«»]+|[\s"'«».,;:!?]+$/g, '')
      .trim();
    if (!cleaned) continue;
    const norm = stripAccentsAndPunct(cleaned).trim();
    if (!norm) continue;
    const tokens = norm.split(/\s+/).filter((t) => t.length >= 2 && !QUERY_STOP_WORDS.has(t));
    if (tokens.length > 0) {
      return tokens.join(' ');
    }
  }
  return null;
}

function matchThreadInRoster(
  query: string,
  threads: NonNullable<TurnContext['activeThreads']>
): { threadId: string; ambiguous: boolean } | null {
  if (!query || threads.length === 0) return null;
  const normQuery = stripAccentsAndPunct(query).trim();
  if (!normQuery) return null;
  const queryTokens = normQuery
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !QUERY_STOP_WORDS.has(t));
  if (queryTokens.length === 0) return null;

  const scored: Array<{ id: string; score: number }> = [];
  for (const th of threads) {
    if (!isRealPersistentThreadId(th.id)) continue;
    const normTitle = stripAccentsAndPunct(th.title || '').trim();
    const normId = (th.id || '').trim().toLowerCase();
    if (normId === normQuery || normTitle === normQuery) {
      return { threadId: th.id, ambiguous: false };
    }
    let score = 0;
    if (normTitle.includes(normQuery)) {
      score += 60;
    }
    let matchedTokens = 0;
    for (const tok of queryTokens) {
      if (normTitle.includes(tok)) {
        matchedTokens += 1;
        score += 20;
      }
    }
    if (matchedTokens === queryTokens.length) {
      score += 25;
    }
    if (score > 0) {
      scored.push({ id: th.id, score });
    }
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    return { threadId: '', ambiguous: true };
  }
  return { threadId: scored[0].id, ambiguous: false };
}

export function mightReferenceExistingThread(input: string): boolean {
  const clean = (input || '').trim();
  if (!clean) return false;
  return extractExplicitThreadTopicQuery(clean) !== null || DEICTIC_EXISTING_THREAD_RE.test(clean);
}

/**
 * Resolves an existing thread referenced in the user's utterance (either by explicit topic/title
 * or deictically to the active bound/focused screen thread) without guessing on ambiguous ties.
 */
export async function resolveReferencedExistingThread(
  input: string,
  context?: TurnContext,
  options?: { allowWorkspaceSearch?: boolean }
): Promise<{ threadId: string; source: 'bound' | 'stage' | 'referenced' } | null> {
  const clean = (input || '').trim();
  if (!clean) return null;

  const activeThreads = context?.activeThreads || [];
  const explicitQuery = extractExplicitThreadTopicQuery(clean);
  if (explicitQuery) {
    const rosterMatch = matchThreadInRoster(explicitQuery, activeThreads);
    if (rosterMatch) {
      return rosterMatch.ambiguous
        ? null
        : { threadId: rosterMatch.threadId, source: 'referenced' };
    }

    if (options?.allowWorkspaceSearch !== false && hasTauriRuntime()) {
      const searchRes = await withBoundedTimeout(
        searchWorkspaceThreads({
          query: explicitQuery,
          workspaceId: context?.workspaceId ?? null,
          includePreview: false,
          limit: 4,
        }).catch(() => null),
        350
      );
      if (searchRes && searchRes.matches.length > 0) {
        if (searchRes.matches.length === 1) {
          return { threadId: searchRes.matches[0].id, source: 'referenced' };
        }
        const [first, second] = searchRes.matches;
        if (first && second && first.score >= second.score + 20) {
          return { threadId: first.id, source: 'referenced' };
        }
        return null;
      }
    }
    return null;
  }

  if (DEICTIC_EXISTING_THREAD_RE.test(clean)) {
    return resolveActiveScreenThreadId(context?.boundThreadId, context?.stage);
  }

  return null;
}

function collectInspectedSnapshots(context?: TurnContext): ThreadRecentContextSnapshot[] {
  const seen = new Set<string>();
  const ordered: ThreadRecentContextSnapshot[] = [];
  if (context?.activeThreadContext && isRealPersistentThreadId(context.activeThreadContext.threadId)) {
    seen.add(context.activeThreadContext.threadId);
    ordered.push(context.activeThreadContext);
  }
  if (context?.inspectedThreads) {
    const entries = Object.values(context.inspectedThreads)
      .filter((s): s is ThreadRecentContextSnapshot => Boolean(s && isRealPersistentThreadId(s.threadId)))
      .sort((a, b) => b.inspectedAt - a.inspectedAt);
    for (const snap of entries) {
      if (seen.has(snap.threadId)) continue;
      seen.add(snap.threadId);
      ordered.push(snap);
    }
  }
  return ordered.slice(0, 2);
}

/**
 * Formats auto-inspected existing thread state and recent turns for the Cascaded LLM prompt,
 * preserving full recommendations on the latest assistant turn within a bounded character cap.
 */
export function formatInspectedThreadContextForPrompt(
  context?: TurnContext,
  maxChars: number = 2200
): string {
  const snapshots = collectInspectedSnapshots(context);
  if (snapshots.length === 0) return '';

  const blocks: string[] = [];
  for (const snap of snapshots) {
    const metaParts: string[] = [
      `ID=${snap.threadId}`,
      `Estado=${snap.needsYou ? `needs_you (${snap.status})` : snap.status}`,
    ];
    if (snap.provider) {
      metaParts.push(`Motor=${snap.provider}${snap.model ? `/${snap.model}` : ''}`);
    }
    const header = `- Hilo "${snap.title}" [${metaParts.join(', ')}] (origen=${snap.source})`;
    const lines: string[] = [header];

    if (snap.pendingApprovalSummary) {
      lines.push(`  * Aprobación pendiente: ${snap.pendingApprovalSummary}`);
    }
    if (snap.pendingUserInputSummary) {
      lines.push(`  * Esperando respuesta del usuario: ${snap.pendingUserInputSummary}`);
    }
    if (snap.failedTools && snap.failedTools.length > 0) {
      lines.push(
        `  * Herramientas fallidas: ${snap.failedTools
          .slice(-2)
          .map((f) => `${f.name} (${f.error})`)
          .join(' | ')}`
      );
    }
    if (snap.activeTools && snap.activeTools.length > 0) {
      lines.push(
        `  * Herramientas activas: ${snap.activeTools
          .slice(-2)
          .map((a) => `${a.name} [${a.status}]`)
          .join(' | ')}`
      );
    }
    if (snap.subagentRuns && snap.subagentRuns.length > 0) {
      lines.push(
        `  * Subagentes: ${snap.subagentRuns
          .slice(-2)
          .map((s) => `${s.role} [${s.status}]${s.summary ? `: ${s.summary}` : ''}`)
          .join(' | ')}`
      );
    }
    if (snap.recentTurns.length > 0) {
      lines.push('  * Últimos turnos:');
      const turns = snap.recentTurns.slice(-6);
      let lastAssistantIdx = -1;
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        if (turns[i].role === 'assistant') {
          lastAssistantIdx = i;
          break;
        }
      }
      turns.forEach((turn, idx) => {
        const label = turn.role === 'user' ? 'Usuario' : 'Asistente';
        const turnCap = idx === lastAssistantIdx ? 900 : 280;
        lines.push(`    - ${label}: ${clampInline(turn.text, turnCap)}`);
      });
    }

    blocks.push(lines.join('\n'));
  }

  const raw = `\n\n## Contexto del Hilo Existente Inspeccionado (últimos turnos y estado real)\n${blocks.join('\n')}`;
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars - 1).trimEnd()}…`;
}

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const DEEP_PATH_RE =
  /(?:[A-Za-z]:\\|\/(?:Users|home|var|tmp|opt|etc|src|src-tauri)\/)(?:[^\s"'`<>|*?]+[\\/])+([^\s"'`<>|*?\\/]+)/g;

function voiceSafeSnippet(raw: string, maxChars: number): string {
  const sanitized = raw
    .replace(DEEP_PATH_RE, '$1')
    .replace(RAW_UUID_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clampInline(sanitized, maxChars);
}

/**
 * Formats the active inspected thread compactly for Realtime S2S instructions (`<= maxChars`),
 * prioritizing pending state and the latest assistant turn so recommendations survive the budget.
 */
export function formatInspectedThreadForRealtime(
  snap?: ThreadRecentContextSnapshot | null,
  maxChars: number = 280
): string {
  if (!snap || maxChars < 48) return '';
  const stateLabel = snap.needsYou ? `ESPERA CONFIRMACIÓN (${snap.status})` : snap.status;
  const lines: string[] = [`HILO EN FOCO ("${voiceSafeSnippet(snap.title, 42)}", ${stateLabel}):`];

  if (snap.pendingApprovalSummary) {
    lines.push(`- Aprobación: ${voiceSafeSnippet(snap.pendingApprovalSummary, 72)}`);
  } else if (snap.pendingUserInputSummary) {
    lines.push(`- Pregunta pendiente: ${voiceSafeSnippet(snap.pendingUserInputSummary, 72)}`);
  }

  const turns = snap.recentTurns.slice(-3);
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    const isLast = i === turns.length - 1;
    const cap = isLast && turn.role === 'assistant' ? 140 : 64;
    lines.push(`- ${turn.role === 'user' ? 'U' : 'A'}: ${voiceSafeSnippet(turn.text, cap)}`);
  }

  const combined = lines.join('\n');
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 1).trimEnd()}…`;
}
