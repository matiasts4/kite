// Kite Code — Proactive External Thread & Autonomous Agent Work Status Watcher (S5)
// Observes top-level workspace Threads and Autonomous Agents (including work launched outside
// Voice Mode) ONLY while a voice session is active and `progressUpdatesEnabled !== false`.
// Detects `running -> completed`, `any -> needsYou`, and `running -> error` transitions,
// fetches a concise 1-sentence reply summary, folds overlapping events through `VoiceTurnArbitrator`,
// and projects proactive entries into the bound voice thread timeline without duplicating subagent alerts.

import * as ipc from '../ipc';
import { buildLiveWorkRadar, type LiveWorkEntry } from './context/liveWorkRadar';
import { readThreadFinalOutput, summarizeSubagentFindingsForVoice } from './subagentReturnWatcher';
import { voiceTurnArbitrator } from './voice/turnArbitrator';
import { voiceSessionStore } from './voice/voiceSessionStore';

export interface WorkStatusWatcherOptions {
  /** Workspace ID to monitor (falls back to active workspace when omitted). */
  getWorkspaceId?: () => string | null | undefined;
  /** Returns true while a voice session (Realtime or Cascaded) is open. */
  isVoiceSessionOpen?: () => boolean;
  /** Spoken delivery sink (routes to Realtime `sendProactiveUpdate` or Cascaded TTS). */
  speak?: (text: string) => void | Promise<void>;
  /** Poll interval in ms while voice session is open (default 8000ms). */
  pollIntervalMs?: number;
  /** Optional reply reader override for deterministic tests. */
  readReply?: (threadId: string) => Promise<string>;
}

interface TrackedExternalRun {
  id: string;
  kind: 'agent' | 'thread';
  name: string;
  provider: string;
  threadId?: string;
  status: string;
  needsYou: boolean;
  pendingQuestion?: string;
  notifiedNeedsYou: boolean;
}

const DEFAULT_POLL_MS = 8000;
const FULL_SWEEP_INTERVAL_MS = 30_000;
const EVENT_DEBOUNCE_MS = 350;

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

function buildCompletionNoticeEs(entry: TrackedExternalRun, replySummary?: string): string {
  const prefix = entry.kind === 'agent' ? `El agente ${entry.name}` : `El hilo "${entry.name}"`;
  if (replySummary) {
    return `${prefix} terminó y comentó: ${replySummary}`;
  }
  return `${prefix} ya terminó su ejecución.`;
}

function buildNeedsYouNoticeEs(entry: LiveWorkEntry): string {
  const prefix = entry.kind === 'agent' ? `El agente ${entry.name}` : `El hilo "${entry.name}"`;
  if (entry.pendingQuestion) {
    return `${prefix} espera tu confirmación: ${entry.pendingQuestion}.`;
  }
  return `${prefix} espera tu confirmación.`;
}

function buildErrorNoticeEs(entry: LiveWorkEntry): string {
  const prefix = entry.kind === 'agent' ? `El agente ${entry.name}` : `El hilo "${entry.name}"`;
  return `${prefix} se detuvo con un error.`;
}

export class ExternalWorkStatusWatcher {
  private readonly options: WorkStatusWatcherOptions;
  private readonly tracked = new Map<string, TrackedExternalRun>();
  private initialized = false;
  private polling = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private eventDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFullSweepAt = 0;
  private unlistenThreadEvent: (() => void) | null = null;
  private disposed = false;

  constructor(options: WorkStatusWatcherOptions = {}) {
    this.options = options;
  }

  public start(): () => void {
    this.disposed = false;
    const pollMs = Math.max(1000, this.options.pollIntervalMs ?? DEFAULT_POLL_MS);

    if (hasTauriRuntime()) {
      void import('@tauri-apps/api/event')
        .then(async (mod) => {
          if (this.disposed || typeof mod?.listen !== 'function') return;
          const unlisten = await mod.listen('chat-thread-event', () => {
            if (this.disposed) return;
            if (this.eventDebounceTimer !== null) {
              clearTimeout(this.eventDebounceTimer);
            }
            this.eventDebounceTimer = setTimeout(() => {
              this.eventDebounceTimer = null;
              if (!this.disposed) {
                void this.pollOnce();
              }
            }, EVENT_DEBOUNCE_MS);
          });
          if (this.disposed) {
            try {
              unlisten();
            } catch {}
            return;
          }
          this.unlistenThreadEvent = unlisten;
        })
        .catch(() => {});
    }

    this.timer = setInterval(() => {
      if (!this.disposed) {
        void this.pollOnce();
      }
    }, pollMs);

    return () => this.stop();
  }

  public stop(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.eventDebounceTimer !== null) {
      clearTimeout(this.eventDebounceTimer);
      this.eventDebounceTimer = null;
    }
    if (this.unlistenThreadEvent) {
      try {
        this.unlistenThreadEvent();
      } catch {}
      this.unlistenThreadEvent = null;
    }
    this.tracked.clear();
    this.initialized = false;
    this.lastFullSweepAt = 0;
  }

  public async pollOnce(): Promise<string[]> {
    if (this.disposed || this.polling) return [];

    const vs = voiceSessionStore.getSnapshot();
    const isOpen = this.options.isVoiceSessionOpen
      ? this.options.isVoiceSessionOpen()
      : vs.phase === 'active' || vs.phase === 'starting';

    if (!isOpen) {
      // Clear tracking when voice session closes so next session starts with a clean baseline
      if (this.initialized) {
        this.tracked.clear();
        this.initialized = false;
      }
      this.lastFullSweepAt = 0;
      return [];
    }

    if (vs.progressUpdatesEnabled === false) {
      return [];
    }

    this.polling = true;
    const emittedNotices: string[] = [];

    try {
      const workspaceId = this.options.getWorkspaceId?.() ?? undefined;
      const boundThreadId = vs.boundThreadId || undefined;
      const readReplyFn = this.options.readReply ?? readThreadFinalOutput;
      const now = Date.now();
      const trackedProfileIds = new Set<string>();
      for (const item of this.tracked.values()) {
        if (item.kind === 'agent') {
          trackedProfileIds.add(item.id);
        }
      }
      const skipIdleProfileDetails =
        this.initialized &&
        this.lastFullSweepAt > 0 &&
        now - this.lastFullSweepAt < FULL_SWEEP_INTERVAL_MS;
      if (!skipIdleProfileDetails) {
        this.lastFullSweepAt = now;
      }

      const radar = await buildLiveWorkRadar({
        workspaceId,
        includeReplies: false,
        readReply: readReplyFn,
        skipIdleProfileDetails,
        trackedProfileIds,
      });
      if (this.disposed) return [];

      // Track only external top-level Threads and Autonomous Agents (never child subagents or the active voice thread)
      const currentEntries: LiveWorkEntry[] = [
        ...radar.agents,
        ...radar.threads.filter((th) => th.id !== boundThreadId),
      ];
      const currentById = new Map<string, LiveWorkEntry>();
      for (const entry of currentEntries) {
        if (entry.kind !== 'agent' && entry.kind !== 'thread') continue;
        currentById.set(`${entry.kind}:${entry.id}`, entry);
      }

      if (!this.initialized) {
        // Seed initial state without spamming notices for historical items.
        // Manual sibling threads are seeded only for blocking `needs_you` gates (never routine completions).
        for (const [key, entry] of currentById.entries()) {
          const isAgentRunning = entry.kind === 'agent' && entry.status === 'running';
          const isNeedsYou = entry.status === 'needs_you' || entry.needsYou;
          if (isAgentRunning || isNeedsYou) {
            this.tracked.set(key, {
              id: entry.id,
              kind: entry.kind as 'agent' | 'thread',
              name: entry.name,
              provider: entry.provider,
              threadId: entry.threadId,
              status: entry.status,
              needsYou: entry.needsYou,
              pendingQuestion: entry.pendingQuestion,
              notifiedNeedsYou: isNeedsYou,
            });
          }
        }
        this.initialized = true;
        return [];
      }

      // 1. Check transitions on currently visible entries
      for (const [key, entry] of currentById.entries()) {
        const prev = this.tracked.get(key);
        const nowNeedsYou = Boolean(entry.needsYou || entry.status === 'needs_you');

        if (nowNeedsYou && (!prev || !prev.notifiedNeedsYou)) {
          emittedNotices.push(buildNeedsYouNoticeEs(entry));
          this.tracked.set(key, {
            id: entry.id,
            kind: entry.kind as 'agent' | 'thread',
            name: entry.name,
            provider: entry.provider,
            threadId: entry.threadId,
            status: entry.status,
            needsYou: true,
            pendingQuestion: entry.pendingQuestion,
            notifiedNeedsYou: true,
          });
          continue;
        }

        // Only Autonomous Agents emit proactive voice alerts on routine running -> completed/error.
        // Manual sibling chat threads stay pull-only (`peek_work_status` / `search_threads`)
        // so split-pane chats typed by the user never spam Voice Mode.
        if (entry.kind === 'thread') {
          if (prev && !nowNeedsYou) {
            this.tracked.delete(key);
          }
          continue;
        }

        if (entry.status === 'running') {
          this.tracked.set(key, {
            id: entry.id,
            kind: entry.kind as 'agent' | 'thread',
            name: entry.name,
            provider: entry.provider,
            threadId: entry.threadId,
            status: 'running',
            needsYou: false,
            notifiedNeedsYou: false,
          });
          continue;
        }

        if (prev && prev.status === 'running') {
          if (entry.status === 'error') {
            emittedNotices.push(buildErrorNoticeEs(entry));
          } else {
            const targetTid = entry.threadId || prev.threadId;
            const rawReply = targetTid ? await readReplyFn(targetTid).catch(() => '') : '';
            const summary = rawReply ? summarizeSubagentFindingsForVoice(rawReply, 150) : '';
            emittedNotices.push(buildCompletionNoticeEs(prev, summary || undefined));
          }
          this.tracked.delete(key);
        } else if (prev && !nowNeedsYou) {
          this.tracked.delete(key);
        }
      }

      // 2. Check previously running agents that disappeared from the active set (completed)
      for (const [key, prev] of Array.from(this.tracked.entries())) {
        if (!currentById.has(key)) {
          if (prev.kind === 'agent' && prev.status === 'running') {
            const rawReply = prev.threadId ? await readReplyFn(prev.threadId).catch(() => '') : '';
            const summary = rawReply ? summarizeSubagentFindingsForVoice(rawReply, 150) : '';
            emittedNotices.push(buildCompletionNoticeEs(prev, summary || undefined));
          }
          this.tracked.delete(key);
        }
      }

      if (this.disposed) return [];

      if (emittedNotices.length > 0) {
        const combined =
          emittedNotices.length === 1
            ? emittedNotices[0]
            : `Actualización de tu proyecto: ${emittedNotices.join(' ')}`;

        if (boundThreadId) {
          voiceSessionStore.addThreadVoiceTurn(boundThreadId, {
            turnId: `proactive-work-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userPrompt: '',
            source: 'voz',
            strategy: 'proactive-work',
            overallSuccess: true,
            reply: combined,
            isProactiveReport: true,
            createdAt: Date.now(),
            completedAt: Date.now() + 1,
          });
        }

        const speakFn = this.options.speak;
        if (speakFn) {
          voiceTurnArbitrator.requestProactiveSpeech(
            combined,
            (textToSpeak) => speakFn(textToSpeak),
            Date.now(),
            {
              role: 'work-watcher',
              summary: combined,
              foldable: true,
            }
          );
        }
      }

      return emittedNotices;
    } catch {
      return [];
    } finally {
      this.polling = false;
    }
  }
}

export function startExternalWorkStatusWatcher(
  options: WorkStatusWatcherOptions = {}
): () => void {
  const watcher = new ExternalWorkStatusWatcher(options);
  return watcher.start();
}
