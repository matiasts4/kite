// Kite Code — Unified Talker/Thinker Protocol, Tool Scoping & Timeline Visibility Classifier
// Shared helpers for Realtime and Cascaded voice paths:
//   - Spoken word budget enforcement (<150 words)
//   - Compact 1-line Thinker progress status formatting (no paths/UUIDs)
//   - Timeline visibility classification ('teleprompter_only' | 'thinker_milestone')
//   - 3-tier Realtime tool allowlists and extended Talker/Thinker tool schemas

import type { ActionReceipt } from '../contract';

export const TALKER_MAX_SPOKEN_WORDS = 150;
export const DEFAULT_REALTIME_SILENCE_MS = 320;
const MAX_THINKER_STATUS_CHARS = 96;

export const THINKER_DISPATCH_ACTION_TYPES = new Set([
  'call_thinker_agent',
  'steer_thinker_agent',
  'cancel_thinker_agent',
  'launch_thread',
  'spawn_subagent',
  'propose_task',
  'confirm_proposal',
  'coordinate_swarm',
  'launch_agent',
]);

export const THREAD_LOCAL_REALTIME_TOOLS = new Set([
  'peek_work_status',
  'peek_changes',
  'peek_files',
  'peek_search',
  'read_diff',
  'read_finding',
  'control_dock',
  'open_browser',
  'control_subagent',
  'inspect_capability',
  'run_capability',
  'stay_silent',
]);

export interface RealtimeToolSchema {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const EXTENDED_TALKER_THINKER_TOOLS: RealtimeToolSchema[] = [
  {
    type: 'function',
    name: 'call_thinker_agent',
    description:
      'Delegate coding, workspace edits, multi-step analysis, or background tasks asynchronously to the Thinker layer (subagent, thread, or autonomous agent) without blocking spoken dialogue.',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'Actionable task instructions for the Thinker worker.',
        },
        targetKind: {
          type: 'string',
          enum: ['subagent', 'thread', 'agent'],
          default: 'subagent',
          description: 'Execution surface: subagent (default), thread, or autonomous agent.',
        },
        role: {
          type: 'string',
          description: 'Optional subagent role label or autonomous agent name.',
        },
        provider: {
          type: 'string',
          enum: ['grok', 'claude', 'codex', 'antigravity', 'opencode'],
          description: 'Optional coding model provider for the Thinker task.',
        },
        oddMode: {
          type: 'boolean',
          description: 'Enable ODD spec-first execution framing.',
        },
        mode: {
          type: 'string',
          enum: ['explore', 'execute', 'odd'],
          description: 'Execution mode: explore (read-only/worker), execute (default), or odd (ODD spec-first).',
        },
        tier: {
          type: 'string',
          enum: ['worker', 'orchestrator'],
          description: 'Target model tier: worker or orchestrator.',
        },
      },
      required: ['task'],
    },
  },
  {
    type: 'function',
    name: 'steer_thinker_agent',
    description:
      'Redirect or correct a currently running Thinker subagent or active thread turn mid-flight without cancelling it.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Optional subagent ID, role, or 1-based index to steer (defaults to latest active).',
        },
        instruction: {
          type: 'string',
          description: 'Concise corrective instruction to inject into the in-flight Thinker run.',
        },
        threadId: {
          type: 'string',
          description: 'Optional thread ID when steering an active thread turn directly.',
        },
      },
      required: ['instruction'],
    },
  },
  {
    type: 'function',
    name: 'cancel_thinker_agent',
    description:
      'Cancel a running delegated Thinker subagent or worker. Set silent=true to cancel quietly without spoken chatter.',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'Optional subagent ID, role, or 1-based index to cancel (defaults to latest active).',
        },
        silent: {
          type: 'boolean',
          description: 'When true, cancel quietly with an empty spoken summary.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'set_progress_updates',
    description: 'Enable or mute spoken background progress updates while Thinker tasks run.',
    parameters: {
      type: 'object',
      properties: {
        enabled: {
          type: 'boolean',
          description: 'Whether to narrate background Thinker progress updates aloud.',
        },
      },
      required: ['enabled'],
    },
  },
  {
    type: 'function',
    name: 'hang_up',
    description: 'End the active voice session cleanly when the user says goodbye or asks to hang up.',
    parameters: {
      type: 'object',
      properties: {
        reason: {
          type: 'string',
          description: 'Optional concise reason for hanging up.',
        },
      },
    },
  },
];

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Cleanly trims overly verbose spoken replies at a sentence or clause boundary
 * so output stays within `maxWords` words without mangling Spanish phrasing.
 */
export function enforceSpokenWordBudget(
  text: string,
  maxWords: number = TALKER_MAX_SPOKEN_WORDS
): string {
  const normalized = (text || '').replace(/\s+/g, ' ').trim();
  if (!normalized || maxWords <= 0) return '';
  if (countWords(normalized) <= maxWords) return normalized;

  const sentences = normalized.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [normalized];
  let acc = '';
  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    const candidate = acc ? `${acc} ${sentence}` : sentence;
    if (countWords(candidate) <= maxWords) {
      acc = candidate;
    } else {
      break;
    }
  }
  if (acc) return acc.trim();

  // Single long sentence: prefer trimming at the last clause boundary before maxWords.
  const words = normalized.split(/\s+/).slice(0, maxWords);
  const sliceText = words.join(' ');
  const clauseMatch = sliceText.match(/^(.+[,;:])\s+\S+$/);
  if (clauseMatch && countWords(clauseMatch[1]) >= Math.max(4, Math.floor(maxWords * 0.5))) {
    const cleanClause = clauseMatch[1].replace(/[,;:]+$/, '').trim();
    return cleanClause.endsWith('.') ? cleanClause : `${cleanClause}.`;
  }
  const cleanSlice = sliceText.replace(/[,;:\-–—]+$/, '').trim();
  return /[.!?…]$/.test(cleanSlice) ? cleanSlice : `${cleanSlice}…`;
}

function stripPathsAndUuids(raw: string): string {
  return raw
    .replace(/[a-zA-Z]:[\\/][^\s,;)]+/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/(?:^|\s)\/(?:[\w.-]+\/)+[\w.-]+/g, ' ')
    .replace(/<<ccr:[a-f0-9]+>>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formats a crisp single-line (<= 96 chars) background Thinker status update
 * with file paths, UUIDs, and CCR hashes stripped out.
 */
export function formatOneLineThinkerStatus(label: string, detail?: string): string {
  const cleanLabel = stripPathsAndUuids(label || '');
  const cleanDetail = detail ? stripPathsAndUuids(detail) : '';
  const combined =
    cleanLabel && cleanDetail
      ? `${cleanLabel}: ${cleanDetail}`
      : cleanLabel || cleanDetail || 'En curso';

  if (combined.length <= MAX_THINKER_STATUS_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_THINKER_STATUS_CHARS - 1).trimEnd()}…`;
}

/**
 * Returns true when an ActionReceipt represents a Thinker dispatch/steering/cancellation
 * or a `run_capability` call that dispatches to `threads.send_message` or `agents.*`.
 */
export function isThinkerDispatchReceipt(receipt: ActionReceipt): boolean {
  if (!receipt || typeof receipt.type !== 'string') return false;
  if (THINKER_DISPATCH_ACTION_TYPES.has(receipt.type)) {
    return true;
  }
  if (receipt.type === 'run_capability' && receipt.data && typeof receipt.data === 'object') {
    const data = receipt.data as Record<string, unknown>;
    const pack = typeof data.pack === 'string' ? data.pack.trim().toLowerCase() : '';
    const op = typeof data.operation === 'string' ? data.operation.trim().toLowerCase() : '';
    if (pack === 'threads' && op === 'send_message') return true;
    if (pack === 'agents' && op.length > 0) return true;
    if (op === 'threads.send_message' || op.startsWith('agents.')) return true;
  }
  return false;
}

/**
 * Classifies whether a voice turn belongs only in the live teleprompter or should
 * project a milestone card into the main chat timeline.
 */
export function classifyVoiceTurnTimelineVisibility(turn: {
  receipts?: ActionReceipt[];
  isProactiveReport?: boolean;
  reply?: string;
}): 'teleprompter_only' | 'thinker_milestone' {
  if (Array.isArray(turn.receipts) && turn.receipts.some((r) => isThinkerDispatchReceipt(r))) {
    return 'thinker_milestone';
  }
  if (turn.isProactiveReport === true && typeof turn.reply === 'string' && turn.reply.trim().length > 0) {
    return 'thinker_milestone';
  }
  return 'teleprompter_only';
}
