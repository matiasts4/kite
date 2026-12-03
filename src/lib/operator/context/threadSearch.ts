// Kite Code — Fast Fuzzy Thread & Agent Chat Search Engine (S3)
// Identifies running, waiting, and recent Threads or Agent chats by natural spoken queries
// (topic, title fragment, provider, live status, streaming line, or bounded message content).

import * as ipc from '../../ipc';
import {
  buildLiveWorkRadar,
  type LiveWorkEntry,
  type LiveWorkItemStatus,
} from './liveWorkRadar';
import { normalizeSpanishVoiceStt } from '../planner/voiceNormalizer';
import { summarizeSubagentFindingsForVoice } from '../subagentReturnWatcher';

export interface ThreadSearchOptions {
  query?: string;
  status?: 'all' | 'running' | 'waiting' | 'idle' | 'error';
  provider?: string;
  workspaceId?: string | null;
  allWorkspaces?: boolean;
  includePreview?: boolean;
  limit?: number;
  /** Optional message body loader override for deterministic testing. */
  loadThreadMessages?: (threadId: string) => Promise<Array<{ role?: string; kind?: string; text?: string; content?: string }>>;
  /** Optional reply reader override for deterministic testing. */
  readReply?: (threadId: string) => Promise<string>;
}

export interface ThreadSearchMatch {
  id: string;
  title: string;
  kind: 'thread' | 'agent' | 'subagent';
  provider: string;
  status: LiveWorkItemStatus;
  needsYou: boolean;
  pendingQuestion?: string;
  liveLine?: string;
  lastReplyPreview?: string;
  matchedSnippet?: string;
  workspaceId?: string | null;
  updatedAtUnixMs: number;
  score: number;
}

export interface ThreadSearchResult {
  query: string;
  statusFilter: string;
  matches: ThreadSearchMatch[];
  runningCount: number;
  needsYouCount: number;
  spokenSummaryEs: string;
}

const STOP_WORDS = new Set([
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'unos',
  'unas',
  'de',
  'del',
  'al',
  'en',
  'con',
  'por',
  'para',
  'sobre',
  'que',
  'qué',
  'cual',
  'cuál',
  'donde',
  'dónde',
  'como',
  'cómo',
  'esta',
  'está',
  'estan',
  'están',
  'estabamos',
  'estábamos',
  'viendo',
  'hablando',
  'trabajando',
  'hilo',
  'hilos',
  'thread',
  'threads',
  'chat',
  'chats',
  'conversacion',
  'conversación',
  'agente',
  'agentes',
  'busca',
  'buscar',
  'encuentra',
  'encontrar',
  'dime',
  'decime',
  'ver',
  'revisa',
  'revisar',
  'the',
  'of',
  'in',
  'on',
  'for',
  'with',
  'about',
]);

export function stripAccentsAndPunct(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeSearchQuery(raw: string): string[] {
  const normalizedVoice = normalizeSpanishVoiceStt(raw).normalized || raw;
  const clean = stripAccentsAndPunct(normalizedVoice);
  if (!clean) return [];
  const rawTokens = clean.split(' ').filter((t) => t.length >= 2);
  const meaningful = rawTokens.filter((t) => !STOP_WORDS.has(t));
  return meaningful.length > 0 ? meaningful : rawTokens;
}

function subsequenceRatio(needle: string, haystack: string): number {
  if (!needle || !haystack) return 0;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length ? needle.length / Math.max(needle.length, haystack.length) : 0;
}

function scoreTextField(tokens: string[], phrase: string, fieldText?: string): number {
  if (!fieldText || tokens.length === 0) return 0;
  const norm = stripAccentsAndPunct(fieldText);
  if (!norm) return 0;

  let score = 0;
  if (phrase && norm === phrase) {
    score += 100;
  } else if (phrase && phrase.length >= 3 && norm.includes(phrase)) {
    score += 70;
  }

  const fieldWords = norm.split(' ').filter(Boolean);
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (fieldWords.some((w) => w === tok)) {
      score += 28;
      matchedTokens += 1;
    } else if (norm.includes(tok)) {
      score += 18;
      matchedTokens += 1;
    } else if (tok.length >= 4 && fieldWords.some((w) => w.startsWith(tok.slice(0, 4)) || subsequenceRatio(tok, w) >= 0.72)) {
      score += 9;
      matchedTokens += 0.5;
    }
  }

  if (tokens.length > 1 && matchedTokens >= tokens.length) {
    score += 24;
  }
  return score;
}

function matchesStatusFilter(
  entry: LiveWorkEntry,
  statusFilter: NonNullable<ThreadSearchOptions['status']>
): boolean {
  if (statusFilter === 'all') return true;
  if (statusFilter === 'running') {
    return entry.status === 'running' || entry.status === 'needs_you';
  }
  if (statusFilter === 'waiting') {
    return entry.status === 'waiting' || entry.status === 'needs_you' || entry.needsYou;
  }
  if (statusFilter === 'error') {
    return entry.status === 'error';
  }
  return entry.status === 'idle' || entry.status === 'completed';
}

async function defaultLoadThreadMessages(
  threadId: string
): Promise<Array<{ role?: string; kind?: string; text?: string; content?: string }>> {
  try {
    if (typeof ipc.loadChatThread !== 'function') return [];
    const thread = await ipc.loadChatThread(threadId);
    const items = (thread as any)?.items || (thread as any)?.messages || [];
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function findBestMessageSnippet(
  messages: Array<{ role?: string; kind?: string; text?: string; content?: string }>,
  tokens: string[],
  phrase: string
): { score: number; snippet?: string; lastAssistant?: string } {
  let bestScore = 0;
  let bestSnippet: string | undefined;
  let lastAssistant: string | undefined;

  const recent = messages.slice(-12);
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    const body = typeof m?.text === 'string' ? m.text : typeof m?.content === 'string' ? m.content : '';
    const trimmed = body.trim();
    if (!trimmed) continue;
    const role = String(m?.role || m?.kind || '').toLowerCase();
    if (!lastAssistant && (role === 'assistant' || role === 'agent')) {
      lastAssistant = summarizeSubagentFindingsForVoice(trimmed, 150) || undefined;
    }
    if (tokens.length > 0) {
      const s = scoreTextField(tokens, phrase, trimmed);
      if (s > bestScore) {
        bestScore = s;
        bestSnippet = summarizeSubagentFindingsForVoice(trimmed, 140) || undefined;
      }
    }
  }

  return { score: bestScore, snippet: bestSnippet, lastAssistant };
}

/**
 * Searches workspace Threads, Autonomous Agent chats, and Subagents using fuzzy multi-signal
 * ranking (title, provider, live status, streaming line, and bounded recent message fallback).
 */
export async function searchWorkspaceThreads(
  options: ThreadSearchOptions = {}
): Promise<ThreadSearchResult> {
  const rawQuery = (options.query || '').trim();
  const statusFilter = options.status ?? 'all';
  const providerFilter = (options.provider || '').trim().toLowerCase();
  const includePreview = options.includePreview !== false;
  const limit = Math.max(1, Math.min(12, options.limit ?? 6));
  const loadMessagesFn = options.loadThreadMessages ?? defaultLoadThreadMessages;

  const radar = await buildLiveWorkRadar({
    workspaceId: options.workspaceId,
    allWorkspaces: options.allWorkspaces,
    includeReplies: includePreview,
    maxReplyReads: includePreview ? Math.min(limit, 5) : 0,
    readReply: options.readReply,
  });

  // Deduplicate entries by threadId (keeping agent/subagent metadata when linked to a thread)
  const candidates: Array<{ entry: LiveWorkEntry; threadId: string; kind: 'thread' | 'agent' | 'subagent' }> = [];
  const seenThreadIds = new Set<string>();
  const pushEntry = (entry: LiveWorkEntry, kind: 'thread' | 'agent' | 'subagent') => {
    const tid = entry.threadId || entry.id;
    if (!tid || seenThreadIds.has(tid)) return;
    if (!matchesStatusFilter(entry, statusFilter)) return;
    if (providerFilter && !entry.provider.toLowerCase().includes(providerFilter)) return;
    seenThreadIds.add(tid);
    candidates.push({ entry, threadId: tid, kind });
  };

  for (const th of radar.threads) pushEntry(th, 'thread');
  for (const ag of radar.agents) {
    if (ag.threadId) pushEntry(ag, 'agent');
  }
  for (const sub of radar.subagents) pushEntry(sub, 'subagent');

  const tokens = tokenizeSearchQuery(rawQuery);
  const phrase = tokens.join(' ');

  type ScoredCandidate = {
    entry: LiveWorkEntry;
    threadId: string;
    kind: 'thread' | 'agent' | 'subagent';
    score: number;
    matchedSnippet?: string;
    lastReplyPreview?: string;
  };

  const scored: ScoredCandidate[] = candidates.map(({ entry, threadId, kind }) => {
    let score = 0;
    const titleScore = scoreTextField(tokens, phrase, entry.name);
    const providerScore = tokens.some((t) => entry.provider.toLowerCase() === t) ? 24 : 0;
    const liveScore = scoreTextField(tokens, phrase, entry.liveLine) * 0.7;
    const questionScore = scoreTextField(tokens, phrase, entry.pendingQuestion) * 0.7;
    const replyScore = scoreTextField(tokens, phrase, entry.lastReplyPreview) * 0.6;

    score = titleScore + providerScore + liveScore + questionScore + replyScore;

    // Status boost: prioritize active/running/needsYou threads naturally
    if (entry.needsYou || entry.status === 'needs_you') score += tokens.length === 0 ? 50 : 12;
    else if (entry.status === 'running') score += tokens.length === 0 ? 40 : 10;
    else if (entry.status === 'waiting') score += tokens.length === 0 ? 30 : 6;
    else if (entry.status === 'completed') score += tokens.length === 0 ? 15 : 2;

    return {
      entry,
      threadId,
      kind,
      score,
      lastReplyPreview: entry.lastReplyPreview,
    };
  });

  // If the user gave a topical query and no candidate strongly matched by title/liveLine,
  // inspect recent messages on up to 6 top candidates to match topics discussed inside the thread.
  const hasStrongTitleMatch = scored.some((c) => c.score >= 55);
  if (tokens.length > 0 && !hasStrongTitleMatch && scored.length > 0) {
    const contentProbe = [...scored]
      .sort((a, b) => (b.entry.updatedAtUnixMs || 0) - (a.entry.updatedAtUnixMs || 0))
      .slice(0, 6);

    const messageResults = await Promise.all(
      contentProbe.map(async (item) => {
        const msgs = await loadMessagesFn(item.threadId);
        return findBestMessageSnippet(msgs, tokens, phrase);
      })
    );

    for (let i = 0; i < contentProbe.length; i++) {
      const probe = messageResults[i];
      if (probe.score > 0) {
        contentProbe[i].score += probe.score * 0.85;
        if (probe.snippet) contentProbe[i].matchedSnippet = probe.snippet;
      }
      if (!contentProbe[i].lastReplyPreview && probe.lastAssistant) {
        contentProbe[i].lastReplyPreview = probe.lastAssistant;
      }
    }
  }

  const filtered =
    tokens.length > 0
      ? scored.filter((c) => {
          const baseBoost =
            c.entry.needsYou || c.entry.status === 'needs_you'
              ? 12
              : c.entry.status === 'running'
                ? 10
                : c.entry.status === 'waiting'
                  ? 6
                  : c.entry.status === 'completed'
                    ? 2
                    : 0;
          return c.score > baseBoost;
        })
      : scored;

  filtered.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.entry.updatedAtUnixMs || 0) - (a.entry.updatedAtUnixMs || 0);
  });

  const matches: ThreadSearchMatch[] = filtered.slice(0, limit).map((item) => ({
    id: item.threadId,
    title: item.entry.name,
    kind: item.kind,
    provider: item.entry.provider,
    status: item.entry.status,
    needsYou: item.entry.needsYou,
    ...(item.entry.pendingQuestion ? { pendingQuestion: item.entry.pendingQuestion } : {}),
    ...(item.entry.liveLine ? { liveLine: item.entry.liveLine } : {}),
    ...(item.lastReplyPreview ? { lastReplyPreview: item.lastReplyPreview } : {}),
    ...(item.matchedSnippet ? { matchedSnippet: item.matchedSnippet } : {}),
    workspaceId: item.entry.workspaceId ?? null,
    updatedAtUnixMs: item.entry.updatedAtUnixMs,
    score: Math.round(item.score),
  }));

  const runningCount = matches.filter((m) => m.status === 'running').length;
  const needsYouCount = matches.filter((m) => m.needsYou || m.status === 'needs_you').length;

  const spokenSummaryEs = buildSpokenThreadSearchSummary(matches, rawQuery, statusFilter);

  return {
    query: rawQuery,
    statusFilter,
    matches,
    runningCount,
    needsYouCount,
    spokenSummaryEs,
  };
}

function statusPhraseEs(m: ThreadSearchMatch): string {
  if (m.needsYou || m.status === 'needs_you') {
    return m.pendingQuestion
      ? `esperando tu confirmación (${m.pendingQuestion})`
      : 'esperando tu confirmación';
  }
  if (m.status === 'running') {
    return m.liveLine ? `en ejecución (${m.liveLine})` : 'en ejecución';
  }
  if (m.status === 'waiting') {
    return 'en espera';
  }
  if (m.status === 'error') {
    return 'con error';
  }
  if (m.lastReplyPreview) {
    return `respondió: ${m.lastReplyPreview}`;
  }
  return 'inactivo';
}

function buildSpokenThreadSearchSummary(
  matches: ThreadSearchMatch[],
  query: string,
  statusFilter: string
): string {
  if (matches.length === 0) {
    if (query) {
      return `No encontré ningún hilo que coincida con "${query}" en este proyecto.`;
    }
    if (statusFilter === 'running') {
      return 'No hay hilos en ejecución en este proyecto ahora mismo.';
    }
    return 'No encontré hilos coincidentes en este proyecto.';
  }

  if (matches.length === 1) {
    const m = matches[0];
    return `Encontré el hilo "${m.title}" con ${m.provider}, ${statusPhraseEs(m)}.`;
  }

  const top = matches.slice(0, 3);
  const bullets = top.map((m) => `"${m.title}" (${m.provider}, ${statusPhraseEs(m)})`).join('; ');
  if (query) {
    return `Encontré ${matches.length} hilos relacionados con "${query}": ${bullets}.`;
  }
  if (statusFilter === 'running') {
    return `Tenés ${matches.length} hilos activos: ${bullets}.`;
  }
  return `Estos son los hilos más relevantes: ${bullets}.`;
}
