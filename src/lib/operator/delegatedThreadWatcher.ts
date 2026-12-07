// Kite Code — Voice-Coupled Delegated Thread & Agent Return Watcher (S5 / T8)
// Keeps top-level Threads (`launch_thread`) and Autonomous Agents (`launch_agent`) launched
// from Voice Mode coupled to their originating voice session. Manual sibling threads typed
// outside Voice Mode remain quiet/pull-only (`L4`/`T7`), whereas Voice-launched targets wake
// immediately on Rust `chat-thread-event` (`threadSettled`) or bounded fallback polling,
// read their final reply, persist concise findings into Working Context / Episodic Memory / CCR,
// project a proactive summary turn into the bound voice timeline, and speak via `VoiceTurnArbitrator`.

import * as ipc from '../ipc';
import { listChatSummaries, loadChatThread } from '../ipc';
import { ctxClient } from './context/ctxClient';
import { recordDelegation } from './context/episodicMemory';
import { upsertSubagentFinding } from './context/workingContext';
import {
  readThreadFinalOutput,
  summarizeSubagentFindingsForVoice,
} from './subagentReturnWatcher';
import { ttsNarrator } from './ttsNarrator';
import { voiceTurnArbitrator } from './voice/turnArbitrator';
import { voiceSessionStore } from './voice/voiceSessionStore';

export type DelegatedThreadKind = 'thread' | 'agent';

export interface TrackedDelegatedThreadMeta {
  threadId: string;
  parentThreadId?: string;
  kind: DelegatedThreadKind;
  title?: string;
  agentId?: string;
  agentName?: string;
  provider?: string;
  oddMode?: boolean;
  task?: string;
  workspaceId?: string;
  dispatchNonce?: number;
  dispatchedAt?: number;
  baselineAssistantItemId?: string | null;
  seenRunning?: boolean;
}

export interface ThreadSettledEventPayload {
  kind?: string;
  threadId?: string;
  runId?: string;
  status?: string;
  ok?: boolean;
  stopped?: boolean;
  waitingForPermission?: boolean;
  isSubagent?: boolean;
  profileId?: string | null;
}

export interface DelegatedThreadWatcherOptions {
  /** Spoken delivery sink (routes to Realtime `sendProactiveUpdate` or Cascaded TTS). */
  speak?: (text: string) => void | Promise<void>;
  /** Returns true while a voice session (Realtime or Cascaded) is open. */
  isVoiceSessionOpen?: () => boolean;
  /** Optional custom thread output reader for deterministic tests. */
  readOutput?: (threadId: string) => Promise<string>;
  /** Optional thread summary loader override for tests. */
  loadThread?: (threadId: string) => Promise<{ status?: string; items?: Array<{ id?: string; kind?: string; text?: string; createdAtUnixMs?: number }> } | null>;
  /** Fallback poll interval in ms while delegated threads are actively tracked (default 5000ms). */
  pollIntervalMs?: number;
  /** Clock override for deterministic tests. */
  now?: () => number;
}

interface WatcherRuntime {
  speak: (text: string) => void | Promise<void>;
  isVoiceSessionOpen: () => boolean;
  readOutput: (threadId: string) => Promise<string>;
  loadThread: (threadId: string) => Promise<{ status?: string; items?: Array<{ id?: string; kind?: string; text?: string; createdAtUnixMs?: number }> } | null>;
  pollIntervalMs: number;
  now: () => number;
}

const STORAGE_KEY = 'kite.voiceCoupledThreads.v1';
const DEFAULT_POLL_MS = 5000;
const MAX_TRACKED_AGE_MS = 45 * 60 * 1000;
const MAX_TRACKED_ENTRIES = 16;

const trackedDelegatedThreads = new Map<string, TrackedDelegatedThreadMeta>();
const handledSettlements = new Set<string>();
const inFlightSettlements = new Set<string>();
const recentlySettledAt = new Map<string, number>();
let storageHydrated = false;
let nextDispatchNonce = 1;

let activeRuntime: WatcherRuntime | null = null;
let unlistenThreadEvent: (() => void) | null = null;
let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
let watcherGeneration = 0;

function readLastAssistantItemMeta(
  items?: Array<{ id?: string; kind?: string; text?: string; createdAtUnixMs?: number }> | null
): { id: string | null; createdAtUnixMs: number; hasText: boolean } {
  if (!Array.isArray(items) || items.length === 0) {
    return { id: null, createdAtUnixMs: 0, hasText: false };
  }
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it?.kind === 'assistant' && typeof it.text === 'string' && it.text.trim().length > 0) {
      return {
        id: typeof it.id === 'string' && it.id.trim() ? it.id.trim() : null,
        createdAtUnixMs: typeof it.createdAtUnixMs === 'number' ? it.createdAtUnixMs : 0,
        hasText: true,
      };
    }
  }
  return { id: null, createdAtUnixMs: 0, hasText: false };
}

function persistTrackedToStorage(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Array.from(trackedDelegatedThreads.values()).slice(-MAX_TRACKED_ENTRIES);
    if (entries.length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {}
}

function hydrateTrackedFromStorage(nowMs: number): void {
  if (storageHydrated) return;
  storageHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    let mutated = false;
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const tid = typeof item.threadId === 'string' ? item.threadId.trim() : '';
      if (!tid) continue;
      const dispatchedAt = typeof item.dispatchedAt === 'number' ? item.dispatchedAt : 0;
      if (dispatchedAt > 0 && nowMs - dispatchedAt > MAX_TRACKED_AGE_MS) {
        mutated = true;
        continue;
      }
      if (!trackedDelegatedThreads.has(tid)) {
        const nonce = typeof item.dispatchNonce === 'number' ? item.dispatchNonce : nextDispatchNonce++;
        if (nonce >= nextDispatchNonce) nextDispatchNonce = nonce + 1;
        trackedDelegatedThreads.set(tid, {
          threadId: tid,
          parentThreadId: typeof item.parentThreadId === 'string' ? item.parentThreadId : undefined,
          kind: item.kind === 'agent' ? 'agent' : 'thread',
          title: typeof item.title === 'string' ? item.title : undefined,
          agentId: typeof item.agentId === 'string' ? item.agentId : undefined,
          agentName: typeof item.agentName === 'string' ? item.agentName : undefined,
          provider: typeof item.provider === 'string' ? item.provider : undefined,
          oddMode: Boolean(item.oddMode),
          task: typeof item.task === 'string' ? item.task : undefined,
          workspaceId: typeof item.workspaceId === 'string' ? item.workspaceId : undefined,
          dispatchNonce: nonce,
          dispatchedAt: dispatchedAt || nowMs,
          baselineAssistantItemId:
            typeof item.baselineAssistantItemId === 'string' ? item.baselineAssistantItemId : null,
          seenRunning: Boolean(item.seenRunning),
        });
      }
    }
    if (mutated) {
      persistTrackedToStorage();
    }
  } catch {}
}

function resolveDisplayName(meta: TrackedDelegatedThreadMeta): string {
  const candidate =
    meta.kind === 'agent'
      ? meta.agentName || meta.title || 'agente'
      : meta.title || meta.agentName || 'delegado';
  return candidate.trim() || (meta.kind === 'agent' ? 'agente' : 'delegado');
}

/**
 * Composes a concise, qualitative Spanish spoken report when a Voice-launched Thread or Agent settles.
 */
export function composeDelegatedThreadReturnSpeech(params: {
  kind: DelegatedThreadKind;
  name: string;
  status: 'completed' | 'failed' | 'waiting';
  oddMode?: boolean;
  findingsSummary?: string;
  errorDetail?: string;
}): string {
  const cleanName = params.name.trim();
  const subject =
    params.kind === 'agent'
      ? `el agente ${cleanName || 'delegado'}`
      : cleanName && cleanName.toLowerCase() !== 'delegado'
        ? `el hilo «${cleanName}»`
        : 'el hilo que lanzamos';
  const subjectCap = subject.charAt(0).toUpperCase() + subject.slice(1);

  if (params.status === 'waiting') {
    const detail = params.findingsSummary ? ` ${params.findingsSummary}` : '';
    return `${subjectCap} espera tu confirmación para seguir.${detail} ¿Querés que lo revisemos o le responda algo?`;
  }

  if (params.status === 'failed') {
    const cleanErr = params.errorDetail
      ? summarizeSubagentFindingsForVoice(params.errorDetail, 140)
      : '';
    return `${subjectCap} se detuvo con un problema${cleanErr ? `: ${cleanErr}` : '.'} ¿Querés que revisemos qué pasó o lo reintente?`;
  }

  const findings = (params.findingsSummary || '').trim();
  const followUp = params.oddMode
    ? '¿Querés que revisemos esa especificación o avanzamos con la implementación?'
    : '¿Querés que profundicemos en esto o le mandemos un siguiente paso?';

  if (findings) {
    return `Terminó ${subject}. ${findings} ${followUp}`;
  }
  return `Terminó ${subject}. ${followUp}`;
}

function defaultSpeak(text: string): void {
  try {
    void ttsNarrator.speak(text).catch(() => {});
  } catch {}
}

function defaultIsVoiceOpen(): boolean {
  const snap = voiceSessionStore.getSnapshot();
  return snap.phase === 'active' || snap.phase === 'starting';
}

function stopFallbackPollIfIdle(): void {
  if (trackedDelegatedThreads.size === 0 && fallbackPollTimer !== null) {
    clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

function ensureFallbackPoll(): void {
  if (!activeRuntime || trackedDelegatedThreads.size === 0 || fallbackPollTimer !== null) return;
  fallbackPollTimer = setInterval(() => {
    void pollTrackedDelegatedThreadsOnce();
  }, activeRuntime.pollIntervalMs);
}

export function hasActiveTrackedDelegatedThreads(): boolean {
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  return trackedDelegatedThreads.size > 0;
}

export function isDelegatedThreadTracked(threadId?: string | null): boolean {
  const clean = (threadId || '').trim();
  if (!clean) return false;
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  return trackedDelegatedThreads.has(clean);
}

export function wasDelegatedThreadRecentlyHandled(
  threadId?: string | null,
  withinMs: number = 60_000
): boolean {
  const clean = (threadId || '').trim();
  if (!clean) return false;
  const settledAt = recentlySettledAt.get(clean);
  if (!settledAt) return false;
  const now = activeRuntime?.now() ?? Date.now();
  if (now - settledAt > withinMs) {
    recentlySettledAt.delete(clean);
    return false;
  }
  return true;
}

export function getTrackedDelegatedThreads(): TrackedDelegatedThreadMeta[] {
  hydrateTrackedFromStorage(activeRuntime?.now() ?? Date.now());
  return Array.from(trackedDelegatedThreads.values());
}

/**
 * Registers a top-level Thread or Autonomous Agent launched from Voice Mode so it stays
 * coupled to the voice session and automatically reports a summary when it completes.
 */
export function trackDelegatedThread(meta: TrackedDelegatedThreadMeta): void {
  const id = (meta.threadId || '').trim();
  if (!id) return;
  const now = activeRuntime?.now() ?? Date.now();
  hydrateTrackedFromStorage(now);

  const nonce = meta.dispatchNonce ?? nextDispatchNonce++;
  if (nonce >= nextDispatchNonce) nextDispatchNonce = nonce + 1;

  // Clear older settlement dedupe keys for this thread so follow-up dispatches report fresh completions.
  for (const key of Array.from(handledSettlements)) {
    if (key.startsWith(`${id}:`)) {
      handledSettlements.delete(key);
    }
  }

  const normalized: TrackedDelegatedThreadMeta = {
    ...meta,
    threadId: id,
    dispatchNonce: nonce,
    dispatchedAt: meta.dispatchedAt ?? now,
    baselineAssistantItemId: meta.baselineAssistantItemId ?? null,
    seenRunning: Boolean(meta.seenRunning),
  };

  trackedDelegatedThreads.set(id, normalized);
  while (trackedDelegatedThreads.size > MAX_TRACKED_ENTRIES) {
    const oldestKey = trackedDelegatedThreads.keys().next().value;
    if (!oldestKey) break;
    trackedDelegatedThreads.delete(oldestKey);
  }
  persistTrackedToStorage();

  if (normalized.parentThreadId) {
    upsertSubagentFinding(normalized.parentThreadId, {
      subagentId: id,
      role: resolveDisplayName(normalized),
      provider: normalized.provider,
      mode: normalized.oddMode ? 'odd' : 'execute',
      status: 'running',
      taskSummary: normalized.task || `${normalized.kind === 'agent' ? 'Agente' : 'Hilo'} ${resolveDisplayName(normalized)}`,
      updatedAt: now,
    });
  }

  ensureFallbackPoll();
}

export function untrackDelegatedThread(threadId: string): void {
  const clean = (threadId || '').trim();
  if (!clean) return;
  trackedDelegatedThreads.delete(clean);
  persistTrackedToStorage();
  stopFallbackPollIfIdle();
}

/**
 * Processes a `chat-thread-event` (`threadSettled`) payload or fallback poll settlement for a
 * Voice-coupled Thread or Autonomous Agent. Ignores unrelated manual sibling threads (`L4`/`T7`).
 */
export async function handleDelegatedThreadSettlementEvent(
  payload: ThreadSettledEventPayload
): Promise<boolean> {
  if (!payload) return false;
  if (payload.kind && payload.kind !== 'threadSettled') return false;
  if (payload.isSubagent) return false;

  const threadId = (payload.threadId || '').trim();
  if (!threadId) return false;

  const now = activeRuntime?.now() ?? Date.now();
  hydrateTrackedFromStorage(now);

  const tracked = trackedDelegatedThreads.get(threadId);
  if (!tracked) {
    // Never announce unrelated manual sibling threads (preserves L4/T7 split-pane quietness).
    return false;
  }

  // If the builder manually stopped the thread, untrack quietly without nagging.
  if (payload.stopped) {
    untrackDelegatedThread(threadId);
    return false;
  }

  const rawStatus = (payload.status || '').toLowerCase();
  const status: 'completed' | 'failed' | 'waiting' | null =
    payload.waitingForPermission || rawStatus === 'waiting' || rawStatus === 'needs_you'
      ? 'waiting'
      : rawStatus === 'error' || rawStatus === 'failed' || payload.ok === false
        ? 'failed'
        : rawStatus === 'idle' || rawStatus === 'completed' || payload.ok === true
          ? 'completed'
          : null;

  if (!status) return false;

  const nonce = tracked.dispatchNonce ?? 0;
  const dedupeKey = `${threadId}:${nonce}:${status}`;
  if (handledSettlements.has(dedupeKey) || inFlightSettlements.has(dedupeKey)) {
    return false;
  }
  inFlightSettlements.add(dedupeKey);

  try {
    const runtime = activeRuntime;
    const voiceSnap = voiceSessionStore.getSnapshot();
    const parentThreadId = (tracked.parentThreadId || voiceSnap.boundThreadId || '').trim();
    const displayName = resolveDisplayName(tracked);
    const reader = runtime?.readOutput ?? readThreadFinalOutput;
    const rawOutput = await reader(threadId).catch(() => '');
    const findingsSummary = rawOutput ? summarizeSubagentFindingsForVoice(rawOutput, 340) : '';

    const speech = composeDelegatedThreadReturnSpeech({
      kind: tracked.kind,
      name: displayName,
      status,
      oddMode: tracked.oddMode,
      findingsSummary,
      errorDetail: status === 'failed' ? rawOutput : undefined,
    });

    handledSettlements.add(dedupeKey);
    recentlySettledAt.set(threadId, now);
    if (status === 'completed' || status === 'failed') {
      trackedDelegatedThreads.delete(threadId);
      persistTrackedToStorage();
      stopFallbackPollIfIdle();
    }

    // 1. Store full output in local CCR & SharedContextStore for follow-up voice turns
    const ccrHash = ctxClient.ccrStoreLocal(rawOutput || findingsSummary || speech);
    void ctxClient
      .sharePut(
        `finding:${threadId}`,
        `${findingsSummary || speech} <<ccr:${ccrHash}>>`,
        {
          scope: tracked.workspaceId ? 'project' : 'session',
          scopeId: tracked.workspaceId || parentThreadId || 'argos-voice',
          agent: displayName,
        }
      )
      .catch(() => {});

    // 2. Update live session Working Context so Argos remembers what the thread concluded
    if (parentThreadId) {
      upsertSubagentFinding(parentThreadId, {
        subagentId: threadId,
        role: displayName,
        provider: tracked.provider,
        mode: tracked.oddMode ? 'odd' : 'execute',
        status,
        taskSummary: tracked.task || `${tracked.kind === 'agent' ? 'Agente' : 'Hilo'} ${displayName}`,
        findingsSummary: findingsSummary || speech,
        updatedAt: now,
      });
    }

    // 3. Update workspace-scoped episodic DelegationLedger
    if (tracked.workspaceId) {
      void recordDelegation(tracked.workspaceId, {
        kind: tracked.kind,
        name: displayName,
        provider: tracked.provider,
        resourceId: threadId,
        taskSummary: tracked.task || `${tracked.kind === 'agent' ? 'Agente' : 'Hilo'} ${displayName}`,
        status: status === 'waiting' ? 'waiting' : status === 'failed' ? 'failed' : 'completed',
        outcomeSummary: findingsSummary || speech,
        updatedAt: now,
      }).catch(() => {});
    }

    // 4. Project proactive summary report into the originating voice thread timeline
    if (parentThreadId) {
      const receiptType = tracked.kind === 'agent' ? 'launch_agent' : 'launch_thread';
      const summaryEs =
        tracked.kind === 'agent'
          ? status === 'completed'
            ? `Agente «${displayName}» terminó con resumen`
            : status === 'waiting'
              ? `Agente «${displayName}» espera confirmación`
              : `Agente «${displayName}» finalizó con error`
          : status === 'completed'
            ? `Hilo «${displayName}» terminó con resumen`
            : status === 'waiting'
              ? `Hilo «${displayName}» espera confirmación`
              : `Hilo «${displayName}» finalizó con error`;

      voiceSessionStore.addThreadVoiceTurn(parentThreadId, {
        turnId: `delegated-thread-return-${threadId}-${nonce}-${status}-${now}`,
        userPrompt: '',
        source: 'voz',
        strategy: 'delegated-thread-return',
        isProactiveReport: true,
        overallSuccess: status !== 'failed',
        receipts: [
          {
            actionIdx: 0,
            type: receiptType,
            ok: status !== 'failed',
            summaryEs,
            spokenSummaryEs: speech,
            data: {
              threadId,
              ...(tracked.title ? { title: tracked.title } : {}),
              ...(tracked.agentId ? { agentId: tracked.agentId } : {}),
              ...(tracked.agentName ? { agentName: tracked.agentName } : {}),
              ...(tracked.provider ? { provider: tracked.provider } : {}),
              ...(tracked.oddMode ? { oddMode: true } : {}),
              parentThreadId,
            },
          },
        ],
        reply: speech,
        createdAt: now,
        completedAt: now + 1,
      });
    }

    // 5. Notify thread list subscribers
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      } catch {}
    }

    // 6. Deliver concise spoken summary via VoiceTurnArbitrator when voice session is open
    const shouldSpeak = runtime ? runtime.isVoiceSessionOpen() : defaultIsVoiceOpen();
    if (
      shouldSpeak &&
      !voiceSnap.speakerMuted &&
      voiceSnap.progressUpdatesEnabled !== false
    ) {
      const speakSink = runtime?.speak ?? defaultSpeak;
      voiceTurnArbitrator.requestProactiveSpeech(
        speech,
        (queuedText) => {
          try {
            const res = speakSink(queuedText);
            if (res instanceof Promise) {
              void res.catch(() => {});
            }
          } catch {}
        },
        now,
        {
          role: displayName,
          summary: findingsSummary || speech,
          foldable: true,
        }
      );
    }

    return true;
  } finally {
    inFlightSettlements.delete(dedupeKey);
  }
}

export async function pollTrackedDelegatedThreadsOnce(): Promise<void> {
  if (!activeRuntime) return;
  const now = activeRuntime.now();
  hydrateTrackedFromStorage(now);

  // Expire stale entries
  let expiredAny = false;
  for (const [id, meta] of Array.from(trackedDelegatedThreads.entries())) {
    if (meta.dispatchedAt && now - meta.dispatchedAt > MAX_TRACKED_AGE_MS) {
      trackedDelegatedThreads.delete(id);
      expiredAny = true;
    }
  }
  if (expiredAny) {
    persistTrackedToStorage();
  }
  if (trackedDelegatedThreads.size === 0) {
    stopFallbackPollIfIdle();
    return;
  }

  let summaries: Array<{ id?: string; status?: string }> = [];
  try {
    const raw = await listChatSummaries();
    if (Array.isArray(raw)) summaries = raw;
  } catch {
    // Non-fatal; individual thread loads below can still detect settlement
  }

  for (const meta of Array.from(trackedDelegatedThreads.values())) {
    const summaryMatch = summaries.find((s) => s.id === meta.threadId);
    let rawStatus = (summaryMatch?.status || '').toLowerCase();

    if (rawStatus === 'running' || rawStatus === 'pending') {
      if (!meta.seenRunning) {
        meta.seenRunning = true;
        persistTrackedToStorage();
      }
      continue;
    }

    if (rawStatus === 'waiting' || rawStatus === 'needs_you') {
      await handleDelegatedThreadSettlementEvent({
        kind: 'threadSettled',
        threadId: meta.threadId,
        status: 'waiting',
        waitingForPermission: true,
        isSubagent: false,
      });
      continue;
    }

    if (rawStatus === 'error' || rawStatus === 'failed') {
      await handleDelegatedThreadSettlementEvent({
        kind: 'threadSettled',
        threadId: meta.threadId,
        status: 'error',
        ok: false,
        isSubagent: false,
      });
      continue;
    }

    // For `idle` / `completed` or agent threads absent from general `listChatSummaries`,
    // inspect the thread snapshot so fast 1-second completions are caught without false positives.
    try {
      const threadDoc = await activeRuntime.loadThread(meta.threadId);
      if (!threadDoc) continue;
      rawStatus = (threadDoc.status || rawStatus || '').toLowerCase();
      if (rawStatus === 'running' || rawStatus === 'pending') {
        if (!meta.seenRunning) {
          meta.seenRunning = true;
          persistTrackedToStorage();
        }
        continue;
      }
      if (rawStatus === 'waiting' || rawStatus === 'needs_you') {
        await handleDelegatedThreadSettlementEvent({
          kind: 'threadSettled',
          threadId: meta.threadId,
          status: 'waiting',
          waitingForPermission: true,
          isSubagent: false,
        });
        continue;
      }
      if (rawStatus === 'error' || rawStatus === 'failed') {
        await handleDelegatedThreadSettlementEvent({
          kind: 'threadSettled',
          threadId: meta.threadId,
          status: 'error',
          ok: false,
          isSubagent: false,
        });
        continue;
      }
      const lastAssistant = readLastAssistantItemMeta(threadDoc.items);
      const hasNewAssistantReply =
        lastAssistant.hasText &&
        (meta.baselineAssistantItemId
          ? lastAssistant.id !== meta.baselineAssistantItemId
          : lastAssistant.createdAtUnixMs === 0 ||
            !meta.dispatchedAt ||
            lastAssistant.createdAtUnixMs >= meta.dispatchedAt - 2000);
      if (meta.seenRunning || hasNewAssistantReply) {
        await handleDelegatedThreadSettlementEvent({
          kind: 'threadSettled',
          threadId: meta.threadId,
          status: 'idle',
          ok: true,
          isSubagent: false,
        });
      }
    } catch {
      // Non-fatal fallback poll error
    }
  }
}

export function startDelegatedThreadWatcher(
  options: DelegatedThreadWatcherOptions = {}
): () => void {
  stopDelegatedThreadWatcher();

  const generation = ++watcherGeneration;
  activeRuntime = {
    speak: options.speak ?? defaultSpeak,
    isVoiceSessionOpen: options.isVoiceSessionOpen ?? defaultIsVoiceOpen,
    readOutput: options.readOutput ?? readThreadFinalOutput,
    loadThread:
      options.loadThread ??
      (async (tid: string) => {
        try {
          return (await loadChatThread(tid)) as any;
        } catch {
          return null;
        }
      }),
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_MS,
    now: options.now ?? (() => Date.now()),
  };

  hydrateTrackedFromStorage(activeRuntime.now());

  let inTauri = false;
  try {
    inTauri = typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    inTauri = false;
  }

  if (inTauri) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<ThreadSettledEventPayload>('chat-thread-event', (event) => {
          if (generation !== watcherGeneration) return;
          void handleDelegatedThreadSettlementEvent(event.payload);
        })
      )
      .then((unlisten) => {
        if (generation !== watcherGeneration) {
          try {
            unlisten();
          } catch {}
          return;
        }
        unlistenThreadEvent = unlisten;
      })
      .catch(() => {});
  }

  ensureFallbackPoll();

  return () => {
    if (generation === watcherGeneration) {
      stopDelegatedThreadWatcher();
    }
  };
}

export function stopDelegatedThreadWatcher(): void {
  watcherGeneration += 1;
  activeRuntime = null;
  if (unlistenThreadEvent) {
    try {
      unlistenThreadEvent();
    } catch {}
    unlistenThreadEvent = null;
  }
  if (fallbackPollTimer !== null) {
    clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

export function resetDelegatedThreadWatcherForTests(): void {
  stopDelegatedThreadWatcher();
  trackedDelegatedThreads.clear();
  handledSettlements.clear();
  inFlightSettlements.clear();
  recentlySettledAt.clear();
  storageHydrated = false;
  nextDispatchNonce = 1;
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }
}
