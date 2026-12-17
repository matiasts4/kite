export const FORK_CONVERSATION_EVENT = 'kite:fork-conversation';

export interface RevivePromptSummary {
  title?: string | null;
  status?: string | null;
  lastPrompt?: string | null;
  lastAssistantSnippet?: string | null;
  errorMessage?: string | null;
  modifiedFiles?: string[];
}

export interface RevivableThreadLike {
  id: string;
  title?: string | null;
  status?: string | null;
  workspaceId?: string | null;
  updatedAtMs?: number | null;
  lastPrompt?: string | null;
  lastAssistantSnippet?: string | null;
  errorMessage?: string | null;
  modifiedFiles?: string[];
}

export interface InterruptedSessionInfo {
  threadId: string;
  title: string;
  status: 'running' | 'error';
  workspaceId?: string | null;
  reason: string;
  lastContextSnapshot: string;
  revivePrompt: string;
}

export interface DetectInterruptedSessionOptions {
  /** Timestamp when the current app session booted; threads updated before this while `running` were interrupted. */
  appStartedAtMs?: number;
  nowMs?: number;
  /** Default 2 minutes when `appStartedAtMs` is not supplied. */
  staleThresholdMs?: number;
}

export interface ForkableMessageLike {
  id?: string;
  role: 'user' | 'assistant' | 'system' | string;
  content: string;
  createdAtMs?: number;
}

export interface ForkedConversationSeed {
  sourceThreadId: string;
  workspaceId?: string | null;
  upToMessageIndex: number;
  branchLabel: string;
  ancestorSummary: string;
  messageCount: number;
  seedPrompt: string;
  createdAtMs: number;
}

const RUNNING_STATUSES = new Set(['running', 'in_progress', 'streaming', 'thinking']);
const ERROR_STATUSES = new Set(['error', 'failed', 'crashed', 'aborted', 'interrupted']);
const DEFAULT_STALE_THRESHOLD_MS = 2 * 60 * 1000;
const MAX_SNIPPET_CHARS = 240;
const MAX_ANCESTOR_SUMMARY_CHARS = 1600;

function compactSnippet(text: string | null | undefined, maxChars: number = MAX_SNIPPET_CHARS): string {
  if (!text) return '';
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Builds a deterministic 1-click revive prompt from an interrupted session's last context snapshot.
 */
export function buildRevivePrompt(summary: RevivePromptSummary): string {
  const title = (summary.title ?? '').trim() || 'previous session';
  const status = (summary.status ?? '').trim().toLowerCase();
  const lines: string[] = [
    `Resume the interrupted session "${title}" cleanly from where it stopped.`,
  ];

  if (status) {
    lines.push(`Previous state: ${status}.`);
  }
  const lastPrompt = compactSnippet(summary.lastPrompt, 280);
  if (lastPrompt) {
    lines.push(`Last user request: ${lastPrompt}`);
  }
  const lastAssistant = compactSnippet(summary.lastAssistantSnippet, 280);
  if (lastAssistant) {
    lines.push(`Last assistant progress: ${lastAssistant}`);
  }
  const err = compactSnippet(summary.errorMessage, 200);
  if (err) {
    lines.push(`Last error: ${err}`);
  }
  if (summary.modifiedFiles && summary.modifiedFiles.length > 0) {
    const files = summary.modifiedFiles.slice(0, 8).join(', ');
    lines.push(`Touched files: ${files}`);
  }

  lines.push(
    'Verify current workspace state first, avoid repeating completed work, and continue the remaining steps.'
  );

  return lines.join('\n');
}

/**
 * Detects threads left in `running` or `error` after an app restart or crash
 * and returns a 1-click revive payload with last context snapshot.
 */
export function detectInterruptedSession(
  thread: RevivableThreadLike | null | undefined,
  opts?: DetectInterruptedSessionOptions
): InterruptedSessionInfo | null {
  if (!thread || !thread.id) return null;

  const rawStatus = (thread.status ?? '').trim().toLowerCase();
  const isRunning = RUNNING_STATUSES.has(rawStatus);
  const isError = ERROR_STATUSES.has(rawStatus);
  if (!isRunning && !isError) {
    return null;
  }

  const nowMs = opts?.nowMs ?? Date.now();
  const updatedAtMs = thread.updatedAtMs ?? 0;

  if (isRunning) {
    if (opts?.appStartedAtMs !== undefined) {
      // Thread is actively running in the current session, not a pre-restart crash.
      if (updatedAtMs >= opts.appStartedAtMs) {
        return null;
      }
    } else if (updatedAtMs > 0) {
      const threshold = opts?.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS;
      if (nowMs - updatedAtMs < threshold) {
        return null;
      }
    }
  }

  const title = (thread.title ?? '').trim() || 'Untitled thread';
  const normalizedStatus: 'running' | 'error' = isError ? 'error' : 'running';
  const reason = isError
    ? compactSnippet(thread.errorMessage, 160) || 'Session ended with an error'
    : 'Session was interrupted while running before restart';

  const snapshotParts: string[] = [];
  if (thread.lastPrompt) {
    snapshotParts.push(`Prompt: ${compactSnippet(thread.lastPrompt, 140)}`);
  }
  if (thread.lastAssistantSnippet) {
    snapshotParts.push(`Progress: ${compactSnippet(thread.lastAssistantSnippet, 140)}`);
  }
  if (thread.errorMessage) {
    snapshotParts.push(`Error: ${compactSnippet(thread.errorMessage, 120)}`);
  }
  const lastContextSnapshot =
    snapshotParts.join(' · ') || 'No prior message snapshot captured.';

  const revivePrompt = buildRevivePrompt({
    title,
    status: normalizedStatus,
    lastPrompt: thread.lastPrompt,
    lastAssistantSnippet: thread.lastAssistantSnippet,
    errorMessage: thread.errorMessage,
    modifiedFiles: thread.modifiedFiles,
  });

  return {
    threadId: thread.id,
    title,
    status: normalizedStatus,
    workspaceId: thread.workspaceId ?? null,
    reason,
    lastContextSnapshot,
    revivePrompt,
  };
}

/**
 * Builds a deterministic conversation fork seed up to `upToMessageIndex` (inclusive),
 * summarizing ancestor context and assigning a clean `"Fork · <title>"` branch label.
 */
export function buildForkedConversationSeed(
  sourceThread: { id: string; title?: string | null; workspaceId?: string | null },
  upToMessageIndex: number,
  messages: readonly ForkableMessageLike[],
  nowMs: number = Date.now()
): ForkedConversationSeed {
  const cleanTitle = (sourceThread.title ?? '').trim().replace(/^Fork\s*·\s*/i, '') || 'Conversation';
  const branchLabel = `Fork · ${cleanTitle}`;

  const safeMaxIndex = Math.max(0, messages.length - 1);
  const clampedIndex =
    messages.length === 0 ? -1 : Math.min(Math.max(0, Math.floor(upToMessageIndex)), safeMaxIndex);

  const slice = clampedIndex >= 0 ? messages.slice(0, clampedIndex + 1) : [];

  const summaryLines: string[] = [];
  let charBudget = MAX_ANCESTOR_SUMMARY_CHARS;

  // Keep the most recent turns within the slice if the ancestor history is long.
  const recentSlice = slice.slice(-10);
  const omittedCount = slice.length - recentSlice.length;
  if (omittedCount > 0) {
    summaryLines.push(`[${omittedCount} earlier message(s) omitted]`);
  }

  for (const msg of recentSlice) {
    const roleTag =
      msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : 'System';
    const excerpt = compactSnippet(msg.content, 200);
    if (!excerpt) continue;
    const line = `- ${roleTag}: ${excerpt}`;
    if (line.length > charBudget && summaryLines.length > 0) {
      summaryLines.push('[truncated for brevity]');
      break;
    }
    summaryLines.push(line);
    charBudget -= line.length;
  }

  const ancestorSummary =
    summaryLines.length > 0 ? summaryLines.join('\n') : 'No ancestor messages captured.';

  const seedPrompt = [
    `Forked from "${cleanTitle}" at message #${clampedIndex + 1} (${slice.length} ancestor message(s)).`,
    'Ancestor context summary:',
    ancestorSummary,
    'Continue exploring this branch from here.',
  ].join('\n');

  return {
    sourceThreadId: sourceThread.id,
    workspaceId: sourceThread.workspaceId ?? null,
    upToMessageIndex: clampedIndex,
    branchLabel,
    ancestorSummary,
    messageCount: slice.length,
    seedPrompt,
    createdAtMs: nowMs,
  };
}

/**
 * Dispatches a `kite:fork-conversation` DOM event so the host workspace can open
 * a new forked thread pre-seeded with ancestor context.
 */
export function dispatchForkConversation(seed: ForkedConversationSeed): boolean {
  if (typeof window === 'undefined') return false;
  return window.dispatchEvent(
    new CustomEvent<ForkedConversationSeed>(FORK_CONVERSATION_EVENT, {
      detail: seed,
    })
  );
}

/**
 * Subscribes to `kite:fork-conversation` events.
 */
export function subscribeForkConversation(
  handler: (seed: ForkedConversationSeed) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const customEvent = event as CustomEvent<ForkedConversationSeed>;
    if (customEvent.detail) {
      handler(customEvent.detail);
    }
  };
  window.addEventListener(FORK_CONVERSATION_EVENT, listener);
  return () => window.removeEventListener(FORK_CONVERSATION_EVENT, listener);
}
