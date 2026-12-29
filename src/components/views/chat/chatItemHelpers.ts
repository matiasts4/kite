import type { ChatItem, SwarmMeta, WorkItemAnswerMeta } from '../../../types';
import { activityIconKind, liveThoughtLine } from './activityPresentation';
import {
  dedupeSubagentItems,
  extractStartedChildThreadId,
  extractStartedRemoteSubagentAddress,
  isHookBlockedInvokeNoise,
  isItemFailed,
  isZeroStepUnbackedFailedItem,
  mergeDuplicateSubagentItems,
} from './subagentRunHelpers';
import {
  extractShowCanvasPayload,
  isFailedShowCanvasToolItem,
  isShowCanvasToolItem,
  isStrictShowCanvasInvocation,
} from './showItemHelpers';
import {
  isTaskListItem,
  projectThreadTaskLists,
  type ThreadTaskListProjection,
} from './taskList/taskListModel';

export {
  liveThoughtLine,
  extractShowCanvasPayload,
  isFailedShowCanvasToolItem,
  isShowCanvasToolItem,
  isStrictShowCanvasInvocation,
};

const KITE_ENVELOPE_AGENT_HEADER = '\nThis is another agent, not the person.\n';

/** Matches agent-to-agent dispatch envelopes and Swarm coordinator wakeups stored as user turns. */
export function isInternalDispatchPromptText(rawText: string | null | undefined): boolean {
  const normalized = (rawText ?? '').replace(/\r\n/g, '\n').trimStart();
  if (
    normalized.startsWith('[kite from="') &&
    normalized.includes(KITE_ENVELOPE_AGENT_HEADER) &&
    (normalized.includes('\nBODY:\n') || normalized.endsWith('\nBODY:'))
  ) {
    return true;
  }
  return normalized.startsWith('[Swarm Coordinator Wakeup — ');
}

/** Returns true when a ChatItem represents an internal orchestrator wakeup rather than a human prompt. */
export function isInternalDispatchItem(item: ChatItem | null | undefined): boolean {
  if (!item || item.kind !== 'user') return false;
  return Boolean(item.internalDispatch) || isInternalDispatchPromptText(item.text);
}

/** Returns true when a user item is a synthetic compaction command (`/compact` / `/compress`) superseded by a CompactionDividerRow. */
export function isInternalCompactionItem(item: ChatItem | null | undefined): boolean {
  if (!item || item.kind !== 'user') return false;
  return Boolean(item.internalCompaction);
}

/** Returns true when any compaction divider item in the thread is actively running. */
export function isThreadCompacting(items: readonly ChatItem[] | null | undefined): boolean {
  if (!Array.isArray(items) || items.length === 0) return false;
  return items.some(
    (item) =>
      item.kind === 'compaction' &&
      (Boolean(item.streaming) || item.compaction?.state === 'running')
  );
}

const WORK_ITEM_ANSWERED_PREFIX = '[Work Item Answered]';

/** Extracts structured work-item decision metadata from structured items or legacy [Work Item Answered] text. */
export function resolveWorkItemAnswerMeta(
  item: ChatItem | null | undefined,
): WorkItemAnswerMeta | null {
  if (!item || item.kind !== 'user') return null;
  if (item.workItemAnswer) {
    const title = (item.workItemAnswer.title ?? '').trim();
    const decisionLabel = (item.workItemAnswer.decisionLabel ?? '').trim();
    if (title.length > 0 || decisionLabel.length > 0) {
      return {
        itemId: (item.workItemAnswer.itemId ?? '').trim(),
        title,
        decisionLabel,
      };
    }
  }
  const normalized = (item.text ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized.startsWith(WORK_ITEM_ANSWERED_PREFIX)) {
    return null;
  }
  const lines = normalized.split('\n');
  const title = lines[0].slice(WORK_ITEM_ANSWERED_PREFIX.length).trim();
  let itemId = '';
  let decisionLabel = '';
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.startsWith('Work item ID:')) {
      itemId = line.slice('Work item ID:'.length).trim();
    } else if (line.startsWith('Decision / Reply:')) {
      decisionLabel = line.slice('Decision / Reply:'.length).trim();
    } else if (line.startsWith('Selected option:') && !decisionLabel) {
      decisionLabel = line.slice('Selected option:'.length).trim();
    }
  }
  if (!title && !decisionLabel) return null;
  return { itemId, title, decisionLabel };
}

/** Returns true when a ChatItem represents a synthetic work-item decision event rather than a user prompt. */
export function isWorkItemAnswerItem(item: ChatItem | null | undefined): boolean {
  return resolveWorkItemAnswerMeta(item) !== null;
}

const HEARTBEAT_OK_SENTINEL_RE = /^HEARTBEAT_OK[\s!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]*$/i;

/** Returns true when an assistant message is solely a quiet routine `HEARTBEAT_OK` sentinel. */
export function isHeartbeatOkText(rawText: string | null | undefined): boolean {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) return false;
  return HEARTBEAT_OK_SENTINEL_RE.test(trimmed);
}

export type SyntheticBackgroundPromptKind =
  | 'routine-look-around'
  | 'routine-safe-background'
  | 'routine-standard'
  | 'learning-review';

export interface SyntheticBackgroundPromptMeta {
  kind: SyntheticBackgroundPromptKind;
  summary: string;
  detailTag?: string;
  fullPrompt: string;
}

const LEARNING_REVIEW_HEADER =
  'You are running an asynchronous closed-loop background learning review (`learning-curator`).';
const LOOK_AROUND_MARKER_RE = /(?:^|\n)\[Look-Around Mode \(Read-Only\)\](?:\n|$)/;
const SAFE_BACKGROUND_MARKER_RE = /(?:^|\n)\[Safe Background Routine\s*·\s*([^\]]+)\](?:\n|$)/;
const ROUTINE_CONTEXT_POLICY_LINE =
  'Context policy: query ODD specs and project history on demand with `kite_memory(action="search_project", query="...")` instead of relying on pushed dumps.';

function summarizeRoutineTask(rawBase: string): string {
  const singleLine = rawBase.replace(/\s+/g, ' ').trim();
  if (!singleLine) return '';
  if (!/HEARTBEAT_OK/i.test(singleLine)) {
    return singleLine;
  }
  const sentences = singleLine.split(/(?<=[.!?])\s+/).filter(Boolean);
  const cleanSentences = sentences.filter((sentence) => !/HEARTBEAT_OK/i.test(sentence));
  if (cleanSentences.length > 0) {
    return cleanSentences.join(' ').trim();
  }
  const withoutTrailingClause = singleLine
    .replace(
      /,?\s*(?:or\s+)?(?:reply|return|respond(?:\s+solely)?(?:\s+with)?)\s+`?HEARTBEAT_OK`?[\s\S]*$/i,
      '',
    )
    .trim();
  if (withoutTrailingClause.length > 0) {
    return /[.!?]$/.test(withoutTrailingClause)
      ? withoutTrailingClause
      : `${withoutTrailingClause}.`;
  }
  return singleLine;
}

/** Extracts compact metadata from compiled routine or background learning-review prompts. */
export function resolveSyntheticBackgroundPromptMeta(
  item: ChatItem | null | undefined,
): SyntheticBackgroundPromptMeta | null {
  if (!item || item.kind !== 'user') return null;
  if (isInternalDispatchItem(item) || isWorkItemAnswerItem(item)) return null;

  const rawText = item.text ?? '';
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  if (normalized.startsWith(LEARNING_REVIEW_HEADER)) {
    const tracksMatch = normalized.match(/^Tracks:\s*(.+)$/m);
    const detailTag = tracksMatch?.[1]?.trim() || undefined;
    return {
      kind: 'learning-review',
      summary: '',
      detailTag,
      fullPrompt: rawText,
    };
  }

  const lookAroundMatch = LOOK_AROUND_MARKER_RE.exec(normalized);
  if (lookAroundMatch) {
    const base = normalized.slice(0, lookAroundMatch.index).trim();
    return {
      kind: 'routine-look-around',
      summary: summarizeRoutineTask(base),
      fullPrompt: rawText,
    };
  }

  const safeBgMatch = SAFE_BACKGROUND_MARKER_RE.exec(normalized);
  if (safeBgMatch) {
    const base = normalized.slice(0, safeBgMatch.index).trim();
    const headerMeta = safeBgMatch[1] ?? '';
    const presetMatch = headerMeta.match(/preset=([a-z0-9_-]+)/i);
    const detailTag = presetMatch?.[1] && presetMatch[1] !== 'custom' ? presetMatch[1] : undefined;
    return {
      kind: 'routine-safe-background',
      summary: summarizeRoutineTask(base),
      detailTag,
      fullPrompt: rawText,
    };
  }

  const contextPolicyIdx = normalized.indexOf(ROUTINE_CONTEXT_POLICY_LINE);
  if (contextPolicyIdx > 0) {
    const base = normalized.slice(0, contextPolicyIdx).trim();
    return {
      kind: 'routine-standard',
      summary: summarizeRoutineTask(base),
      fullPrompt: rawText,
    };
  }

  return null;
}

export const QUIET_TURN_NOTE_TEXT =
  'The provider has not sent an update. Stop the turn if this stays quiet.';

const QUIET_NOTICE_RE =
  /(?:^|\n|\s*)The provider has not sent an update\.\s*(?:Stop the turn if this stays quiet\.)?\s*/gi;

const LAUNCH_PREAMBLE_RE =
  /^\s*(?:Lancé el subagente[\s\S]*?Estoy esperando su respuesta\.?|I launched the subagent[\s\S]*?Waiting for its response\.?)(?:\s+|(?=\n))/i;

const SYSTEM_MESSAGE_CASE1_HEADER =
  'The following is a <SYSTEM_MESSAGE> not actually sent by the user';
const SYSTEM_MESSAGE_OPEN_TAG = '<SYSTEM_MESSAGE>';
const SYSTEM_MESSAGE_CLOSE_TAG = '</SYSTEM_MESSAGE>';

function hasNewlineThenMessageTag(afterOpen: string): boolean {
  let i = 0;
  while (i < afterOpen.length && (afterOpen[i] === ' ' || afterOpen[i] === '\t')) {
    i++;
  }
  if (afterOpen.slice(i, i + 2) === '\r\n') {
    i += 2;
  } else if (afterOpen[i] === '\n') {
    i += 1;
  } else {
    return false;
  }
  while (i < afterOpen.length) {
    while (i < afterOpen.length && (afterOpen[i] === ' ' || afterOpen[i] === '\t')) {
      i++;
    }
    if (afterOpen.slice(i, i + 2) === '\r\n') {
      i += 2;
      continue;
    }
    if (afterOpen[i] === '\n') {
      i += 1;
      continue;
    }
    return afterOpen.startsWith('[Message]', i);
  }
  return false;
}

function findSystemMessageEnvelope(
  s: string,
  from: number,
): { blockStart: number; blockEnd: number } | null {
  let pos1 = from;
  let case1: { start: number; afterHeader: number } | null = null;
  while (pos1 < s.length) {
    const idx = s.indexOf(SYSTEM_MESSAGE_CASE1_HEADER, pos1);
    if (idx < 0) break;
    if (idx > 0 && s[idx - 1] === '`') {
      pos1 = idx + SYSTEM_MESSAGE_CASE1_HEADER.length;
      continue;
    }
    case1 = { start: idx, afterHeader: idx + SYSTEM_MESSAGE_CASE1_HEADER.length };
    break;
  }

  let pos2 = from;
  let case2: { start: number; afterHeader: number } | null = null;
  while (pos2 < s.length) {
    const idx = s.indexOf(SYSTEM_MESSAGE_OPEN_TAG, pos2);
    if (idx < 0) break;
    if (idx > 0 && s[idx - 1] === '`') {
      pos2 = idx + SYSTEM_MESSAGE_OPEN_TAG.length;
      continue;
    }
    const afterOpenIdx = idx + SYSTEM_MESSAGE_OPEN_TAG.length;
    if (hasNewlineThenMessageTag(s.slice(afterOpenIdx))) {
      case2 = { start: idx, afterHeader: afterOpenIdx };
      break;
    }
    pos2 = afterOpenIdx;
  }

  const chosen =
    case1 && case2 ? (case1.start <= case2.start ? case1 : case2) : case1 ?? case2;
  if (!chosen) return null;

  let blockStart = chosen.start;
  if (chosen.start > 0 && s[chosen.start - 1] === '\n') {
    const beforeNlEnd =
      chosen.start >= 2 && s[chosen.start - 2] === '\r'
        ? chosen.start - 2
        : chosen.start - 1;
    const prevNl = s.lastIndexOf('\n', beforeNlEnd - 1);
    const lineStart = prevNl >= 0 ? prevNl + 1 : 0;
    if (s.slice(lineStart, beforeNlEnd).trim() === 'user') {
      blockStart = lineStart;
    }
  }

  const closeIdx = s.indexOf(SYSTEM_MESSAGE_CLOSE_TAG, chosen.afterHeader);
  const blockEnd =
    closeIdx >= 0 ? closeIdx + SYSTEM_MESSAGE_CLOSE_TAG.length : s.length;
  return { blockStart, blockEnd };
}

function stripSystemMessageEnvelopes(rawText: string): string {
  let cursor = 0;
  let out = '';
  let strippedAny = false;
  let pendingSeam = false;

  while (cursor < rawText.length) {
    const env = findSystemMessageEnvelope(rawText, cursor);
    if (!env) break;
    const before = rawText.slice(cursor, env.blockStart);
    if (before.trim().length === 0) {
      pendingSeam = true;
    } else {
      if (pendingSeam) {
        out = out.trimEnd();
        if (out.length > 0) out += '\n\n';
        out += before.trimStart();
      } else {
        out += before;
      }
      pendingSeam = true;
    }
    strippedAny = true;
    cursor = env.blockEnd;
  }

  if (!strippedAny) return rawText;

  const tail = rawText.slice(cursor);
  if (tail.trim().length === 0) {
    return out.trimEnd();
  }
  if (pendingSeam) {
    out = out.trimEnd();
    if (out.length > 0) out += '\n\n';
    out += tail.trimStart();
  } else {
    out += tail;
  }
  return out;
}

/** Strips internal `:::suggestion` and ```` ```kite-agent-offer ```` protocol directives outside code fences. */
export function stripStructuredAgentDirectives(rawText: string): string {
  if (!rawText) return '';
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const kept: string[] = [];
  let regularFenceChar: '`' | '~' | null = null;
  let inDirectiveFence = false;
  let inSuggestionBlock = false;
  let strippedAny = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (regularFenceChar) {
      kept.push(line);
      if (trimmed.startsWith(regularFenceChar.repeat(3))) {
        regularFenceChar = null;
      }
      continue;
    }

    if (inSuggestionBlock) {
      strippedAny = true;
      if (trimmed.startsWith(':::') || trimmed.endsWith(':::')) {
        inSuggestionBlock = false;
      }
      continue;
    }

    if (inDirectiveFence) {
      strippedAny = true;
      if (/^`{3,}/.test(trimmed)) {
        inDirectiveFence = false;
      }
      continue;
    }

    if (/^:::\s*suggestion(?=$|[\s{])/i.test(trimmed)) {
      strippedAny = true;
      const afterMarker = trimmed.replace(/^:::\s*suggestion/i, '').trimEnd();
      if (!afterMarker.endsWith(':::')) {
        inSuggestionBlock = true;
      }
      continue;
    }

    if (/^`{3,}\s*kite-agent-offer\b/i.test(trimmed)) {
      strippedAny = true;
      inDirectiveFence = true;
      continue;
    }

    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      regularFenceChar = trimmed[0] as '`' | '~';
      kept.push(line);
      continue;
    }

    kept.push(line);
  }

  if (!strippedAny) return rawText;
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

function hasAgentOfferBlock(rawText: string): boolean {
  if (!rawText.includes('kite-agent-offer')) return false;
  return /```kite-agent-offer\s*\r?\n[\s\S]*?\r?\n```/.test(rawText);
}

export function sanitizeAssistantProtocolText(rawText: string): string {
  const withoutSystemEnvelopes = stripSystemMessageEnvelopes(rawText);
  if (withoutSystemEnvelopes.length === 0) {
    return '';
  }

  const withoutProtocolBlobs = withoutSystemEnvelopes
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        if (
          trimmed.includes('"type"') &&
          (trimmed.includes('"step-finish"') ||
            trimmed.includes('"step_finish"') ||
            trimmed.includes('"tool-call"') ||
            trimmed.includes('"tokens"') ||
            trimmed.includes('"sessionID"'))
        ) {
          return false;
        }
      }
      return true;
    })
    .join('\n');

  let cleaned = stripStructuredAgentDirectives(withoutProtocolBlobs);
  const withoutQuiet = cleaned.replace(QUIET_NOTICE_RE, '\n').trim();
  if (withoutQuiet.length > 0) {
    cleaned = withoutQuiet;
  }
  const withoutLaunchPreamble = cleaned.replace(LAUNCH_PREAMBLE_RE, '');
  if (withoutLaunchPreamble.trim().length > 0) {
    cleaned = withoutLaunchPreamble;
  }
  return cleaned;
}

/** Unwraps `<proposed_plan>` containers and strips internal protocol noise from assistant text. */
export function visibleAssistantText(rawText: string): string {
  const unwrapped = rawText.replace(/<\/?proposed_plan>/g, (match, offset, full) => {
    const before = offset > 0 ? full[offset - 1] : '';
    const after = full[offset + match.length] ?? '';
    return before === '`' && after === '`' ? match : '\n';
  });
  return sanitizeAssistantProtocolText(unwrapped);
}

/** Returns true when a `note` item renders nothing visible in the transcript. */
export function isHiddenNoteItem(item: ChatItem | null | undefined): boolean {
  if (!item || item.kind !== 'note') return false;
  const trimmed = item.text.trim();
  if (trimmed.length === 0) return true;
  return !item.streaming && trimmed === QUIET_TURN_NOTE_TEXT;
}

export function userMessageFolds(text: string): boolean {
  return text.length > 500 || text.split('\n').length > 12;
}

/** Preview after the headline, so a streaming row does not repeat the same sentence. */
export function reasoningPreviewRemainder(text: string, summary: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!summary || flat === summary) return '';
  if (flat.startsWith(summary)) return flat.slice(summary.length).trim();
  return flat;
}

export type TranscriptRow =
  | { kind: 'work'; id: string; items: ChatItem[] }
  | { kind: 'subagentGroup'; id: string; items: ChatItem[] }
  | { kind: 'item'; item: ChatItem; taskLifecycleId?: string };

function isSubagentItem(item: ChatItem): boolean {
  return (
    (item.kind === 'tool' || item.kind === 'command') &&
    (item.toolKind === 'subagent' || Boolean(item.subagentMeta)) &&
    item.toolKind !== 'swarm' &&
    !item.swarmMeta
  );
}

function isSwarmItem(item: ChatItem): boolean {
  return (
    (item.kind === 'tool' || item.kind === 'command') &&
    (item.toolKind === 'swarm' || Boolean(item.swarmMeta))
  );
}

function isUngroupedSubagentOrSwarm(item: ChatItem): boolean {
  return isSubagentItem(item) || isSwarmItem(item);
}

const RENDERED_CHAT_KINDS = new Set([
  'user',
  'assistant',
  'reasoning',
  'tool',
  'command',
  'error',
  'note',
  'quotaHandoff',
  'compaction',
]);

function isNonRenderedTranscriptItem(item: ChatItem): boolean {
  if (isInternalDispatchItem(item) || isInternalCompactionItem(item)) return true;
  const rawKind = String((item as { kind?: unknown }).kind ?? '');
  if (!RENDERED_CHAT_KINDS.has(rawKind)) return true;
  if (item.kind === 'note' && isHiddenNoteItem(item)) return true;
  if (item.kind === 'reasoning' && item.text.trim().length === 0) return true;
  if (
    item.kind === 'assistant' &&
    visibleAssistantText(item.text).trim().length === 0 &&
    !hasAgentOfferBlock(item.text)
  ) {
    return true;
  }
  if (item.kind === 'quotaHandoff' && !item.handoffOffer) return true;
  if (item.taskList?.removed) return true;
  if (isSubagentItem(item) && isHookBlockedInvokeNoise(item)) return true;
  return false;
}

const MAX_GROUPED_ROW_THREADS = 12;
const MAX_CACHED_GROUPED_ROWS_PER_THREAD = 1024;
const DEFAULT_GROUPED_ROWS_BUCKET = '__default__';
const groupedRowsCacheByThread = new Map<string, Map<string, TranscriptRow>>();

function getGroupedRowsBucket(threadId?: string): Map<string, TranscriptRow> {
  const key = threadId && threadId.trim().length > 0 ? threadId : DEFAULT_GROUPED_ROWS_BUCKET;
  let bucket = groupedRowsCacheByThread.get(key);
  if (bucket) {
    // Refresh LRU order.
    groupedRowsCacheByThread.delete(key);
    groupedRowsCacheByThread.set(key, bucket);
    return bucket;
  }
  if (groupedRowsCacheByThread.size >= MAX_GROUPED_ROW_THREADS) {
    const oldestKey = groupedRowsCacheByThread.keys().next().value;
    if (oldestKey !== undefined) {
      groupedRowsCacheByThread.delete(oldestKey);
    }
  }
  bucket = new Map<string, TranscriptRow>();
  groupedRowsCacheByThread.set(key, bucket);
  return bucket;
}

function areItemRefsEqual(a: readonly ChatItem[], b: readonly ChatItem[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function stabilizeTranscriptRows(rows: TranscriptRow[], threadId?: string): TranscriptRow[] {
  const bucket = getGroupedRowsBucket(threadId);
  if (bucket.size > MAX_CACHED_GROUPED_ROWS_PER_THREAD) {
    bucket.clear();
  }
  return rows.map((row) => {
    const key =
      row.kind === 'item'
        ? row.taskLifecycleId
          ? `task:${row.taskLifecycleId}`
          : `item:${row.item.id}`
        : row.id;
    const prev = bucket.get(key);
    let chosen: TranscriptRow = row;
    if (prev && prev.kind === row.kind) {
      if (
        row.kind === 'item' &&
        prev.kind === 'item' &&
        prev.item === row.item &&
        prev.taskLifecycleId === row.taskLifecycleId
      ) {
        chosen = prev;
      } else if (
        (row.kind === 'work' && prev.kind === 'work' && areItemRefsEqual(prev.items, row.items)) ||
        (row.kind === 'subagentGroup' &&
          prev.kind === 'subagentGroup' &&
          areItemRefsEqual(prev.items, row.items))
      ) {
        chosen = prev;
      }
    }
    bucket.set(key, chosen);
    return chosen;
  });
}

/**
 * Identifies 0-step unbacked failed subagent attempts in a turn that are superseded by
 * another non-failed or step-bearing subagent in the same user-to-user turn.
 */
function findSupersededTurnNoiseIds(items: readonly ChatItem[]): Set<string> {
  const suppressed = new Set<string>();
  let turnSubagents: ChatItem[] = [];

  const flushTurn = () => {
    if (turnSubagents.length > 1) {
      const hasRealSubagent = turnSubagents.some(
        (it) => !isItemFailed(it) || (it.subagentMeta?.stepCount ?? 0) > 0,
      );
      if (hasRealSubagent) {
        for (const it of turnSubagents) {
          if (isZeroStepUnbackedFailedItem(it)) {
            suppressed.add(it.id);
          }
        }
      }
    }
    turnSubagents = [];
  };

  for (const item of items) {
    if (item.kind === 'user' && !isInternalDispatchItem(item)) {
      flushTurn();
      continue;
    }
    if (isSubagentItem(item) && !isHookBlockedInvokeNoise(item)) {
      turnSubagents.push(item);
    }
  }
  flushTurn();
  return suppressed;
}

function pickNonEmptyString(
  primary?: string | null,
  fallback?: string | null,
): string | null | undefined {
  if (typeof primary === 'string' && primary.trim().length > 0) return primary;
  if (typeof fallback === 'string' && fallback.trim().length > 0) return fallback;
  return primary !== undefined ? primary : fallback;
}

function mergeStringArrays(earlier?: string[], later?: string[]): string[] | undefined {
  const combined: string[] = [];
  const seen = new Set<string>();
  for (const list of [earlier, later]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const trimmed = typeof entry === 'string' ? entry.trim() : '';
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      combined.push(entry);
    }
  }
  return combined.length > 0 ? combined : (later ?? earlier);
}

function mergeSwarmMeta(
  prev: SwarmMeta | null | undefined,
  next: SwarmMeta | null | undefined,
): SwarmMeta | null | undefined {
  if (!prev) return next;
  if (!next) return prev;
  const prevRec = prev as unknown as Record<string, unknown>;
  const nextRec = next as unknown as Record<string, unknown>;
  const lastPostBody = pickNonEmptyString(
    nextRec.lastPostBody as string | null | undefined,
    prevRec.lastPostBody as string | null | undefined,
  );
  const lastPostAuthor = pickNonEmptyString(
    nextRec.lastPostAuthor as string | null | undefined,
    prevRec.lastPostAuthor as string | null | undefined,
  );
  const lastPostChannel = pickNonEmptyString(
    nextRec.lastPostChannel as string | null | undefined,
    prevRec.lastPostChannel as string | null | undefined,
  );
  return {
    ...prev,
    ...next,
    swarmId: pickNonEmptyString(next.swarmId, prev.swarmId),
    engine: next.engine ?? prev.engine,
    swarmTitle: pickNonEmptyString(next.swarmTitle, prev.swarmTitle),
    channel: pickNonEmptyString(next.channel, prev.channel),
    memberName: pickNonEmptyString(next.memberName, prev.memberName),
    memberNames: mergeStringArrays(prev.memberNames, next.memberNames),
    model: pickNonEmptyString(next.model, prev.model),
    workspaceMode: pickNonEmptyString(next.workspaceMode, prev.workspaceMode),
    brief: pickNonEmptyString(next.brief, prev.brief),
    postText: pickNonEmptyString(next.postText, prev.postText),
    seq: next.seq ?? prev.seq,
    mentions: next.mentions && next.mentions.length > 0 ? next.mentions : prev.mentions,
    ...(lastPostBody !== undefined ? { lastPostBody } : {}),
    ...(lastPostAuthor !== undefined ? { lastPostAuthor } : {}),
    ...(lastPostChannel !== undefined ? { lastPostChannel } : {}),
  };
}

function mergeSwarmItems(acc: ChatItem, next: ChatItem): ChatItem {
  return {
    ...acc,
    ...next,
    id: acc.id,
    createdAtUnixMs: acc.createdAtUnixMs,
    title: pickNonEmptyString(next.title, acc.title) ?? acc.title,
    detail: pickNonEmptyString(next.detail, acc.detail) ?? acc.detail,
    text: pickNonEmptyString(next.text, acc.text) ?? acc.text,
    status: next.status ?? acc.status,
    streaming: Boolean(next.streaming),
    exitCode: next.exitCode ?? acc.exitCode,
    swarmMeta: mergeSwarmMeta(acc.swarmMeta, next.swarmMeta),
  };
}

/**
 * Returns true when a tool/command item is an edit or terminal execution action.
 * Inside `groupTranscriptRows`, edits and commands fold into unified collapsible
 * `ChatWorkGroup` bursts; this helper remains for ungrouped `ChatItemRow` rendering.
 */
export function isTimelineActionItem(item: ChatItem): boolean {
  if (item.kind !== 'tool' && item.kind !== 'command') return false;
  if (isSubagentItem(item) || isSwarmItem(item)) return false;
  if (isShowCanvasToolItem(item) || isStrictShowCanvasInvocation(item)) return false;
  if (item.kind === 'command') return true;
  const iconKind = activityIconKind(item);
  return iconKind === 'edit' || iconKind === 'shell';
}

export function groupTranscriptRows(
  items: ChatItem[],
  threadId?: string,
  taskProjection?: ThreadTaskListProjection,
): TranscriptRow[] {
  const supersededNoiseIds = findSupersededTurnNoiseIds(items);
  const resolvedTaskProjection = taskProjection ?? projectThreadTaskLists(items);
  const resolvedSwarmIds = new Set<string>();
  for (const item of items) {
    if (isNonRenderedTranscriptItem(item) || supersededNoiseIds.has(item.id)) continue;
    if (!isSwarmItem(item)) continue;
    const explicit = item.swarmMeta?.swarmId?.trim();
    if (explicit) resolvedSwarmIds.add(explicit);
  }
  const soleResolvedSwarmId =
    resolvedSwarmIds.size === 1 ? (resolvedSwarmIds.values().next().value as string) : null;
  const canonicalSwarmKey = (item: ChatItem): string => {
    const explicit = item.swarmMeta?.swarmId?.trim();
    if (explicit) return explicit;
    return soleResolvedSwarmId ?? 'default';
  };
  const mergedSwarmByKey = new Map<string, ChatItem>();
  const firstSwarmItemIdByKey = new Map<string, string>();
  for (const item of items) {
    if (isNonRenderedTranscriptItem(item) || supersededNoiseIds.has(item.id)) continue;
    if (!isSwarmItem(item)) continue;
    const key = canonicalSwarmKey(item);
    const existing = mergedSwarmByKey.get(key);
    if (!existing) {
      mergedSwarmByKey.set(key, item);
      firstSwarmItemIdByKey.set(key, item.id);
    } else {
      mergedSwarmByKey.set(key, mergeSwarmItems(existing, item));
    }
  }

  const canonicalSubagentKey = (item: ChatItem): string | null => {
    const remoteAddr = extractStartedRemoteSubagentAddress(item.text)?.address;
    if (remoteAddr) return `sid:${remoteAddr}`;
    const cid = (item.subagentMeta?.childThreadId || extractStartedChildThreadId(item.text) || '').trim();
    if (cid) return `cid:${cid}`;
    const sid = (item.subagentMeta?.subagentId || '').trim();
    if (sid && sid !== item.id && !sid.startsWith('call_') && !sid.startsWith('t_')) {
      return `sid:${sid}`;
    }
    return null;
  };
  const mergedSubagentByKey = new Map<string, ChatItem>();
  const firstSubagentItemIdByKey = new Map<string, string>();
  for (const item of items) {
    if (isNonRenderedTranscriptItem(item) || supersededNoiseIds.has(item.id)) continue;
    if (!isSubagentItem(item)) continue;
    const key = canonicalSubagentKey(item);
    if (!key) continue;
    const existing = mergedSubagentByKey.get(key);
    if (!existing) {
      mergedSubagentByKey.set(key, item);
      firstSubagentItemIdByKey.set(key, item.id);
    } else {
      mergedSubagentByKey.set(key, mergeDuplicateSubagentItems(existing, item));
    }
  }

  const result: TranscriptRow[] = [];
  let currentWork: ChatItem[] = [];
  let pendingBurstTasks: Array<{ item: ChatItem; lifecycleId: string }> = [];
  let currentSubagents: ChatItem[] = [];

  const flushWork = () => {
    if (currentWork.length > 0) {
      const hasToolOrCommand = currentWork.some(
        (entry) => entry.kind === 'tool' || entry.kind === 'command',
      );
      if (hasToolOrCommand) {
        result.push({
          kind: 'work',
          id: `work-${currentWork[0]?.id ?? result.length}`,
          items: currentWork,
        });
      } else {
        for (const entry of currentWork) {
          result.push({ kind: 'item', item: entry });
        }
      }
      currentWork = [];
    }
    if (pendingBurstTasks.length > 0) {
      for (const task of pendingBurstTasks) {
        result.push({ kind: 'item', item: task.item, taskLifecycleId: task.lifecycleId });
      }
      pendingBurstTasks = [];
    }
  };

  const flushSubagents = () => {
    const deduped = dedupeSubagentItems(currentSubagents);
    if (deduped.length >= 2) {
      result.push({
        kind: 'subagentGroup',
        id: `subagents-${deduped[0]?.id ?? result.length}`,
        items: deduped,
      });
    } else if (deduped.length === 1) {
      result.push({ kind: 'item', item: deduped[0] });
    }
    currentSubagents = [];
  };

  for (const item of items) {
    // Non-rendered items (notices, hidden quiet notes, empty/protocol assistant chunks, suppressed noise) must not split active or settled bursts.
    if (isNonRenderedTranscriptItem(item) || supersededNoiseIds.has(item.id)) {
      continue;
    }
    if (isSwarmItem(item)) {
      const key = canonicalSwarmKey(item);
      if (firstSwarmItemIdByKey.get(key) !== item.id) {
        continue;
      }
      flushSubagents();
      flushWork();
      result.push({ kind: 'item', item: mergedSwarmByKey.get(key) ?? item });
      continue;
    }
    if (isSubagentItem(item)) {
      const subKey = canonicalSubagentKey(item);
      if (subKey && firstSubagentItemIdByKey.get(subKey) !== item.id) {
        continue;
      }
      flushWork();
      currentSubagents.push(subKey ? (mergedSubagentByKey.get(subKey) ?? item) : item);
      continue;
    }
    flushSubagents();
    if (isTaskListItem(item)) {
      if (resolvedTaskProjection.hiddenItemIds.has(item.id)) {
        continue;
      }
      const taskEntry = resolvedTaskProjection.byItemId.get(item.id);
      if (taskEntry) {
        if (taskEntry.isHiddenControl || taskEntry.isDuplicateNoop || taskEntry.isSuperseded) {
          continue;
        }
        const existingIdx = pendingBurstTasks.findIndex(
          (pending) => pending.lifecycleId === taskEntry.lifecycleId,
        );
        if (existingIdx >= 0) {
          pendingBurstTasks[existingIdx] = { item, lifecycleId: taskEntry.lifecycleId };
        } else {
          pendingBurstTasks.push({ item, lifecycleId: taskEntry.lifecycleId });
        }
        continue;
      }
    }
    if (item.kind === 'tool' || item.kind === 'command') {
      if (
        isShowCanvasToolItem(item) ||
        (isStrictShowCanvasInvocation(item) && Boolean(item.streaming))
      ) {
        flushWork();
        result.push({ kind: 'item', item });
        continue;
      }
      currentWork.push(item);
      continue;
    }
    if (item.kind === 'reasoning') {
      currentWork.push(item);
      continue;
    }
    flushWork();
    result.push({ kind: 'item', item });
  }
  flushSubagents();
  flushWork();
  return stabilizeTranscriptRows(result, threadId);
}

/** Index of the trailing action group, looking past burst-anchored living task rows so live work groups stay active. */
export function liveActivityRowIndex(rows: TranscriptRow[]): number {
  let idx = rows.length - 1;
  while (idx >= 0) {
    const candidate = rows[idx];
    if (
      candidate?.kind === 'item' &&
      (Boolean(candidate.taskLifecycleId) || isTaskListItem(candidate.item))
    ) {
      idx -= 1;
      continue;
    }
    break;
  }
  if (idx < 0) return -1;
  const last = rows[idx];
  if (!last) return -1;
  if (last.kind === 'work' || last.kind === 'subagentGroup') return idx;
  if (
    last.kind === 'item' &&
    (last.item.kind === 'reasoning' ||
      last.item.kind === 'tool' ||
      last.item.kind === 'command' ||
      isUngroupedSubagentOrSwarm(last.item))
  ) {
    return idx;
  }
  return -1;
}
