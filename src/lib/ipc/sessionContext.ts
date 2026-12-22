import { invokeFlatCommand, isTauriEnvironment } from './core';

export interface SessionContextStats {
  ok: boolean;
  hasSessionData: boolean;
  sessionId: string;
  requests: number;
  rawTokens: number;
  compressedTokens: number;
  savedTokens: number;
  grossTokensSaved: number;
  savingsPercent: number;
  cacheHitPct: number;
  foldCount: number;
  foldsPaidBack: number;
  ccrRetrieveCalls: number;
  ccrRetrievedTokens: number;
  ledgerSamples: number;
  ledgerInputTokens: number;
  ledgerCachedTokens: number;
  topAttributionCause: string | null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseSessionContextStats(payload: unknown): SessionContextStats | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = payload as Record<string, unknown>;
  if (raw.ok !== true) return null;
  return {
    ok: true,
    hasSessionData: raw.hasSessionData === true,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : '',
    requests: Math.max(0, asNumber(raw.requests)),
    rawTokens: Math.max(0, asNumber(raw.rawTokens)),
    compressedTokens: Math.max(0, asNumber(raw.compressedTokens)),
    savedTokens: Math.max(0, asNumber(raw.savedTokens)),
    grossTokensSaved: Math.max(0, asNumber(raw.grossTokensSaved)),
    savingsPercent: Math.max(0, asNumber(raw.savingsPercent)),
    cacheHitPct: Math.max(0, asNumber(raw.cacheHitPct)),
    foldCount: Math.max(0, asNumber(raw.foldCount)),
    foldsPaidBack: Math.max(0, asNumber(raw.foldsPaidBack)),
    ccrRetrieveCalls: Math.max(0, asNumber(raw.ccrRetrieveCalls)),
    ccrRetrievedTokens: Math.max(0, asNumber(raw.ccrRetrievedTokens)),
    ledgerSamples: Math.max(0, asNumber(raw.ledgerSamples)),
    ledgerInputTokens: Math.max(0, asNumber(raw.ledgerInputTokens)),
    ledgerCachedTokens: Math.max(0, asNumber(raw.ledgerCachedTokens)),
    topAttributionCause:
      typeof raw.topAttributionCause === 'string' && raw.topAttributionCause.trim()
        ? raw.topAttributionCause
        : null,
  };
}

export async function fetchSessionContextStats(
  sessionId: string
): Promise<SessionContextStats | null> {
  const cleanId = sessionId.trim();
  if (!cleanId || !isTauriEnvironment()) return null;
  try {
    const raw = await invokeFlatCommand<unknown>('fetch_session_context_stats', {
      sessionId: cleanId,
    });
    return parseSessionContextStats(raw);
  } catch (err) {
    console.warn('[sessionContext] fetch_session_context_stats failed:', err);
    return null;
  }
}

export interface CompactThreadResult {
  ok: boolean;
  threadId?: string;
  tokensBefore?: number | null;
  tokensAfter?: number | null;
  maskedToolOutputs?: number;
  droppedReasoningBlocks?: number;
  summary?: string | null;
  detail?: string | null;
}

export async function compactThreadContext(
  threadId: string,
  instructions?: string
): Promise<CompactThreadResult | null> {
  const cleanId = threadId.trim();
  if (!cleanId || !isTauriEnvironment()) return null;
  const trimmedInstructions = instructions?.trim();
  try {
    const raw = await invokeFlatCommand<unknown>('compact_thread_context', {
      threadId: cleanId,
      ...(trimmedInstructions ? { instructions: trimmedInstructions } : {}),
    });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return raw as CompactThreadResult;
  } catch (err) {
    console.warn('[sessionContext] compact_thread_context failed:', err);
    return null;
  }
}
