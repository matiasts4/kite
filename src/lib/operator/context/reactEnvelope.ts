// Kite Code — Structured ReAct Observation Envelope (`<= 450` tokens per hop)
// Formats `peek_*` and `read_finding` receipts deterministically while preserving
// file paths, diff hunks, symbol matches, summary bullets, and `<<ccr:HASH>>` pointers.

import type { ActionReceipt } from '../contract';
import { ctxClient } from './ctxClient';

export const REACT_OBSERVATION_MAX_TOKENS = 450;
const APPROX_CHARS_PER_TOKEN = 4;

export interface ReactObservationEnvelope {
  type: string;
  text: string;
  estimatedTokens: number;
  truncated: boolean;
  ccrHash?: string;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / APPROX_CHARS_PER_TOKEN);
}

function compactToBudget(text: string, maxChars: number): { text: string; truncated: boolean } {
  const clean = (text || '').trim();
  if (clean.length <= maxChars) {
    return { text: clean, truncated: false };
  }
  const headBudget = Math.max(80, Math.floor(maxChars * 0.7));
  const tailBudget = Math.max(40, Math.floor(maxChars * 0.25));
  const head = clean.slice(0, headBudget).trimEnd();
  const tail = clean.slice(clean.length - tailBudget).trimStart();
  return {
    text: `${head}\n… [compactado]\n${tail}`.slice(0, maxChars),
    truncated: true,
  };
}

function formatCcrPointer(rawHash: unknown): string | null {
  if (typeof rawHash !== 'string' || !rawHash.trim()) return null;
  const clean = rawHash.trim().replace(/^<<ccr:/i, '').replace(/>>$/, '');
  return clean ? `<<ccr:${clean}>>` : null;
}

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const DEEP_PATH_RE = /(?:[A-Za-z]:\\|\/(?:Users|home|var|tmp|opt|etc|src|src-tauri)\/)(?:[^\s"'`<>|*?]+[\\/])+([^\s"'`<>|*?\\/]+)/g;

function sanitizeVoiceSafeText(raw: unknown, maxLen: number = 160): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(DEEP_PATH_RE, '$1')
    .replace(RAW_UUID_RE, '[id]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function appendStructuredDataSections(
  lines: string[],
  type: string,
  data: Record<string, unknown>
): string | undefined {
  let detectedHash: string | undefined;
  const ccrPointer = formatCcrPointer(data.ccrHash ?? data.hash);
  if (ccrPointer) {
    detectedHash = ccrPointer.slice(6, -2);
  }

  if (type === 'peek_changes' || type === 'read_diff') {
    if (typeof data.branch === 'string' && data.branch) {
      lines.push(`Rama: ${data.branch}`);
    }
    const files = Array.isArray(data.files) ? data.files : [];
    if (files.length > 0) {
      const fileLines = files
        .slice(0, 12)
        .map((f: any) => `- ${f.path} (${f.status || 'modified'}${f.staged ? ', staged' : ''})`);
      lines.push(`Archivos:\n${fileLines.join('\n')}`);
    }
    const diffs = Array.isArray(data.diffs) ? data.diffs : [];
    for (const diff of diffs.slice(0, 3)) {
      const d = diff as Record<string, unknown>;
      const added = typeof d.added === 'number' ? d.added : 0;
      const removed = typeof d.removed === 'number' ? d.removed : 0;
      const hunks = Array.isArray(d.hunks) ? d.hunks.slice(0, 4).join(' | ') : '';
      const header = `Diffs (${String(d.path || '')}, +${added}/-${removed})${hunks ? ` ${hunks}` : ''}:`;
      const preview = typeof d.preview === 'string' ? d.preview.trim() : '';
      lines.push(preview ? `${header}\n${preview}` : header);
    }
    if (typeof data.preview === 'string' && data.preview.trim() && diffs.length === 0) {
      lines.push(`Diffs:\n${data.preview.trim()}`);
    }
  } else if (type === 'peek_files') {
    if (typeof data.path === 'string') {
      lines.push(`Archivo: ${data.path} (modo: ${String(data.mode || 'signatures')})`);
    }
    if (typeof data.content === 'string' && data.content.trim()) {
      lines.push(`Contenido:\n${data.content.trim()}`);
    }
  } else if (type === 'peek_search') {
    const matches = Array.isArray(data.matches) ? data.matches : [];
    if (matches.length > 0) {
      const formatted = matches
        .slice(0, 12)
        .map((m: any) => {
          const loc = m.line ? `${m.path}:${m.line}` : String(m.path || '');
          const snip = typeof m.snippet === 'string' ? m.snippet.trim().slice(0, 140) : '';
          return `- ${loc}${snip ? ` → ${snip}` : ''}`;
        })
        .join('\n');
      lines.push(`Coincidencias:\n${formatted}`);
    }
  } else if (type === 'read_finding') {
    if (typeof data.source === 'string' && data.source) {
      lines.push(`Origen: ${data.source}`);
    }
    if (typeof data.content === 'string' && data.content.trim()) {
      lines.push(`Contenido:\n${data.content.trim()}`);
    }
  } else if (type === 'peek_agents' || type === 'peek_work_status') {
    const formatItem = (it: any): string => {
      const name = String(it.name || it.role || it.title || it.id || 'item');
      const status = it.needsYou ? 'needs_you' : String(it.status || 'idle');
      const provider = it.provider || it.engine ? ` (${it.provider || it.engine})` : '';
      const detail =
        it.pendingQuestion || it.needsYouQuestion
          ? ` | Pendiente: ${String(it.pendingQuestion || it.needsYouQuestion).slice(0, 110)}`
          : it.liveLine || it.latestActivity
            ? ` | En curso: ${String(it.liveLine || it.latestActivity).slice(0, 110)}`
            : it.lastReplyPreview || it.findingsSummary
              ? ` | Respondió: ${String(it.lastReplyPreview || it.findingsSummary).slice(0, 130)}`
              : '';
      return `- ${name} [${status}]${provider}${detail}`;
    };

    const agentsList = Array.isArray(data.agents)
      ? data.agents
      : Array.isArray(data.autonomousAgents)
        ? data.autonomousAgents
        : [];
    if (agentsList.length > 0) {
      lines.push(`Agentes:\n${agentsList.slice(0, 8).map(formatItem).join('\n')}`);
    }
    const subagents = Array.isArray(data.subagents) ? data.subagents : [];
    if (subagents.length > 0) {
      lines.push(`Subagentes:\n${subagents.slice(0, 8).map(formatItem).join('\n')}`);
    }
    const threads = Array.isArray(data.threads) ? data.threads : [];
    if (threads.length > 0) {
      lines.push(`Hilos:\n${threads.slice(0, 8).map(formatItem).join('\n')}`);
    }
    const terminals = Array.isArray(data.terminals) ? data.terminals : [];
    if (terminals.length > 0) {
      lines.push(`Terminales:\n${terminals.slice(0, 6).map(formatItem).join('\n')}`);
    }
    const routines = Array.isArray(data.routines) ? data.routines : [];
    if (routines.length > 0) {
      lines.push(
        `Rutinas:\n${routines
          .slice(0, 6)
          .map((r: any) => `- ${r.name || r.id} (${r.enabled ? 'activa' : 'pausada'})`)
          .join('\n')}`
      );
    }
    if (typeof data.swarmTitle === 'string' && data.swarmTitle) {
      lines.push(`Swarm: ${data.swarmTitle}`);
    }
  } else if (type === 'search_threads') {
    const matches = Array.isArray(data.matches) ? data.matches : [];
    if (matches.length > 0) {
      const formatted = matches
        .slice(0, 8)
        .map((m: any) => {
          const status = m.needsYou ? 'needs_you' : String(m.status || 'idle');
          const detail = m.pendingQuestion
            ? ` | Pendiente: ${String(m.pendingQuestion).slice(0, 100)}`
            : m.liveLine
              ? ` | Vivo: ${String(m.liveLine).slice(0, 100)}`
              : m.matchedSnippet
                ? ` | Coincidencia: ${String(m.matchedSnippet).slice(0, 110)}`
                : m.lastReplyPreview
                  ? ` | Último: ${String(m.lastReplyPreview).slice(0, 110)}`
                  : '';
          return `- "${m.title || m.id}" [ID=${m.id}, ${m.kind || 'thread'}, ${m.provider || 'chat'}, ${status}]${detail}`;
        })
        .join('\n');
      lines.push(`Hilos encontrados:\n${formatted}`);
    }
  } else if (type === 'inspect_thread') {
    const title = sanitizeVoiceSafeText(data.title || 'Hilo', 80) || 'Hilo';
    const rawStatus = String(data.status || 'idle');
    const status = data.needsYou ? `needs_you (${rawStatus})` : rawStatus;
    const provider = typeof data.provider === 'string' ? data.provider : 'chat';
    const model = typeof data.model === 'string' && data.model ? `/${data.model}` : '';
    const ws = sanitizeVoiceSafeText(data.workspaceName || data.workspaceId || '', 40);
    lines.push(`Hilo: "${title}" [${status}] (${provider}${model}${ws && ws !== '[id]' ? `, ${ws}` : ''})`);

    const pendingApproval = data.pendingApproval as Record<string, unknown> | null | undefined;
    if (pendingApproval && typeof pendingApproval === 'object') {
      const target = sanitizeVoiceSafeText(
        pendingApproval.title || pendingApproval.toolName || pendingApproval.command || 'acción pendiente',
        120
      );
      lines.push(`Aprobación pendiente: ${target}`);
    }
    const pendingUserInput = data.pendingUserInput as Record<string, unknown> | null | undefined;
    if (pendingUserInput && typeof pendingUserInput === 'object') {
      const question = sanitizeVoiceSafeText(
        pendingUserInput.question || pendingUserInput.title || 'respuesta pendiente',
        120
      );
      lines.push(`Esperando respuesta: ${question}`);
    }

    const failedTools = Array.isArray(data.failedTools) ? data.failedTools : [];
    if (failedTools.length > 0) {
      const formatted = failedTools
        .slice(0, 4)
        .map((ft: any) => {
          const name = sanitizeVoiceSafeText(ft.name || 'tool', 40);
          const err = sanitizeVoiceSafeText(ft.error || ft.summary || 'error', 120);
          return `- ${name}: ${err}`;
        })
        .join('\n');
      lines.push(`Herramientas fallidas:\n${formatted}`);
    }

    const activeTools = Array.isArray(data.activeTools) ? data.activeTools : [];
    if (activeTools.length > 0) {
      const formatted = activeTools
        .slice(0, 4)
        .map((at: any) => {
          const name = sanitizeVoiceSafeText(at.name || 'tool', 40);
          const st = sanitizeVoiceSafeText(at.status || 'running', 24);
          const sum = sanitizeVoiceSafeText(at.summary || '', 90);
          return `- ${name} [${st}]${sum ? `: ${sum}` : ''}`;
        })
        .join('\n');
      lines.push(`Herramientas activas:\n${formatted}`);
    }

    const subagentRuns = Array.isArray(data.subagentRuns) ? data.subagentRuns : [];
    if (subagentRuns.length > 0) {
      const formatted = subagentRuns
        .slice(0, 4)
        .map((sr: any) => {
          const role = sanitizeVoiceSafeText(sr.role || 'subagent', 30);
          const st = sanitizeVoiceSafeText(sr.status || 'unknown', 24);
          const sum = sanitizeVoiceSafeText(sr.summary || '', 80);
          const filesNote = typeof sr.changedFilesCount === 'number' ? ` (${sr.changedFilesCount} archivos)` : '';
          return `- ${role} [${st}]${filesNote}${sum ? `: ${sum}` : ''}`;
        })
        .join('\n');
      lines.push(`Subagentes:\n${formatted}`);
    }

    const recentTurns = Array.isArray(data.recentTurns) ? data.recentTurns : [];
    if (recentTurns.length > 0) {
      const sliced = recentTurns.slice(-4);
      let lastAssistantIdx = -1;
      for (let i = sliced.length - 1; i >= 0; i -= 1) {
        if (String(sliced[i]?.role || '') === 'assistant') {
          lastAssistantIdx = i;
          break;
        }
      }
      const formatted = sliced
        .map((t: any, idx: number) => {
          const cap = idx === lastAssistantIdx ? 420 : 180;
          return `[${String(t.role || 'turn')}] ${sanitizeVoiceSafeText(t.text || '', cap)}`;
        })
        .join('\n');
      lines.push(`Turnos recientes:\n${formatted}`);
    }
  } else if (type === 'peek_runs') {
    const runs = Array.isArray(data.runs) ? data.runs : [];
    if (runs.length > 0) {
      lines.push(
        `Ejecuciones:\n${runs
          .slice(0, 8)
          .map((r: any) => `- ${r.turnId || 'run'}: ${r.outcome || 'running'}`)
          .join('\n')}`
      );
    }
  } else if (type === 'recall_conversations') {
    if (typeof data.text === 'string' && data.text.trim()) {
      lines.push(`Contenido:\n${data.text.trim()}`);
    } else if (Array.isArray(data.entries) && data.entries.length > 0) {
      lines.push(
        `Conversaciones:\n${data.entries
          .slice(0, 6)
          .map((e: any) => `- ${e.title || e.id} (${e.cli || 'chat'})`)
          .join('\n')}`
      );
    }
  } else {
    const fallbackJson = JSON.stringify(data);
    if (fallbackJson && fallbackJson !== '{}') {
      lines.push(`Datos: ${fallbackJson}`);
    }
  }

  if (ccrPointer) {
    lines.push(`Referencia: ${ccrPointer}`);
  }

  return detectedHash;
}

/**
 * Formats a single ReAct observation receipt into a bounded (`<= 450` tokens) structured envelope.
 */
export function formatReactObservation(
  receipt: ActionReceipt,
  maxTokens: number = REACT_OBSERVATION_MAX_TOKENS
): ReactObservationEnvelope {
  const safeMaxTokens = Math.max(60, Math.min(REACT_OBSERVATION_MAX_TOKENS, maxTokens));
  const maxChars = safeMaxTokens * APPROX_CHARS_PER_TOKEN;
  const lines: string[] = [`[Observación ${receipt.type}]`, `Resumen: ${receipt.summaryEs}`];

  let ccrHash: string | undefined;
  if (receipt.data && typeof receipt.data === 'object' && !Array.isArray(receipt.data)) {
    ccrHash = appendStructuredDataSections(
      lines,
      receipt.type,
      receipt.data as Record<string, unknown>
    );
  } else if (receipt.data !== undefined) {
    lines.push(`Datos: ${String(receipt.data)}`);
  }

  const rawText = lines.join('\n');
  let compacted = compactToBudget(rawText, maxChars);

  // Ensure <<ccr:HASH>> pointer survives compaction when present
  const ccrTag = ccrHash ? `<<ccr:${ccrHash}>>` : null;
  if (ccrTag && compacted.truncated && !compacted.text.includes(ccrTag)) {
    const suffix = `\nReferencia: ${ccrTag}`;
    const trimmed = compacted.text.slice(0, Math.max(40, maxChars - suffix.length)).trimEnd();
    compacted = { text: `${trimmed}${suffix}`, truncated: true };
  }

  return {
    type: receipt.type,
    text: compacted.text,
    estimatedTokens: estimateTokens(compacted.text),
    truncated: compacted.truncated,
    ...(ccrHash ? { ccrHash } : {}),
  };
}

/**
 * Formats a batch of ReAct hop receipts into a combined prompt observation block.
 */
export function formatReactObservationBatch(
  receipts: ActionReceipt[],
  maxTokensPerHop: number = REACT_OBSERVATION_MAX_TOKENS
): string {
  if (!receipts || receipts.length === 0) return '';
  const perHop =
    receipts.length > 1
      ? Math.max(120, Math.floor(maxTokensPerHop / Math.min(receipts.length, 3)))
      : maxTokensPerHop;
  return receipts.map((r) => formatReactObservation(r, perHop).text).join('\n\n');
}

/**
 * Async variant that leverages `ctxClient.packVoiceContext` when Tauri `kite-ctx` is active,
 * falling back to deterministic local compaction.
 */
export async function formatReactObservationWithCtx(
  receipt: ActionReceipt,
  maxTokens: number = REACT_OBSERVATION_MAX_TOKENS
): Promise<ReactObservationEnvelope> {
  const syncEnv = formatReactObservation(receipt, maxTokens);
  if (!syncEnv.truncated) {
    return syncEnv;
  }
  try {
    const packed = await ctxClient.packVoiceContext({
      workingContextSummary: syncEnv.text,
      maxTokens,
    });
    if (packed.packedText && packed.estimatedTokens <= maxTokens) {
      return {
        type: receipt.type,
        text: packed.packedText,
        estimatedTokens: packed.estimatedTokens,
        truncated: true,
        ...(syncEnv.ccrHash ? { ccrHash: syncEnv.ccrHash } : {}),
      };
    }
  } catch {
    // Keep deterministic sync envelope
  }
  return syncEnv;
}
