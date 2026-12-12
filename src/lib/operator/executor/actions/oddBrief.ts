// Kite Code — Delegation Brief Framing (Explore Read-Only vs ODD-First vs Execute)
// & Concise Spoken Summary Helpers

import type { SubagentDelegationMode } from '../../contract';
import {
  createArgosReminder,
  getArgosBrief,
  type ArgosBriefPeriod,
  type ArgosBriefSnapshot,
  type NotificationTier,
  type ReactiveReminderRecord,
} from '../../../ipc/argosBrief';

const ODD_MENTION_RE = /\bodd\b|odd\/tasks\//i;
const READ_ONLY_MENTION_RE = /\bsolo\s+lectura\b|\bread[- ]only\b|\bsin\s+editar\s+archivos\b/i;
const QUALITATIVE_VOICE_BRIEF_RE =
  /##\s*Detalle\s+t[eé]cnic|sin\s+(?:mencionar|nombrar)\s+nombres\s+de\s+archivos/i;
const EXPLORE_QUALITATIVE_FORMAT =
  'Empieza SIEMPRE con un resumen ejecutivo cualitativo en español de 2 a 3 oraciones pensado para leer en voz alta (qué ocurre, por qué y qué opciones o decisiones conviene analizar con el usuario), sin mencionar nombres de archivos, rutas, extensiones ni números de línea. Si necesitas dejar referencias de archivos o símbolos para seguimiento posterior, colócalas al final bajo `## Detalle técnico`.';

export interface OddBriefOptions {
  oddMode?: boolean;
  mode?: SubagentDelegationMode;
  targetKind?: 'thread' | 'subagent' | 'agent';
  tier?: 'orchestrator' | 'worker';
  handoffKey?: string;
}

function appendHandoffPointer(text: string, handoffKey?: string): string {
  const cleanKey = handoffKey?.trim();
  if (!cleanKey || text.includes(cleanKey)) {
    return text;
  }
  return `${text}\n\nContexto compartido kite-ctx: \`kite ctx share get ${cleanKey} --scope project\``;
}

/**
 * Resolves the effective delegation mode while preserving backward compatibility
 * with legacy `oddMode?: boolean` callers.
 */
export function resolveDelegationMode(opts?: OddBriefOptions): SubagentDelegationMode {
  if (opts?.mode) return opts.mode;
  if (opts?.oddMode === true) return 'odd';
  if (opts?.tier === 'worker') return 'execute';
  if (opts?.targetKind === 'subagent') return 'explore';
  return 'execute';
}

/**
 * Formats a delegated task body according to its delegation mode:
 * - `explore` (and `oddMode !== true`): appends concise read-only exploration framing
 *   so the subagent inspects facts and reports back without editing files or creating ODDs.
 * - `odd` (or `oddMode === true` when not explicitly `explore`): appends ODD-first guidance
 *   so the delegated Thread/Subagent/Agent drafts or updates `odd/tasks/<slug>.md` before mutating code.
 * - `execute`: leaves the task clean without forcing read-only or ODD ceremony.
 */
export function formatDelegatedTask(rawTask: string, opts?: OddBriefOptions): string {
  const clean = rawTask.trim();
  if (!clean) return clean;

  const mode = opts?.mode;
  const shouldUseOdd = mode === 'odd' || (opts?.oddMode === true && mode !== 'explore');
  const shouldUseExplore = mode === 'explore' && !shouldUseOdd;

  if (shouldUseExplore) {
    if (READ_ONLY_MENTION_RE.test(clean)) {
      if (QUALITATIVE_VOICE_BRIEF_RE.test(clean)) {
        return appendHandoffPointer(clean, opts?.handoffKey);
      }
      return appendHandoffPointer(`${clean}\n\n${EXPLORE_QUALITATIVE_FORMAT}`, opts?.handoffKey);
    }
    return appendHandoffPointer(
      `${clean}\n\n` +
        `Modo exploración (solo lectura): inspecciona el código y los hechos relevantes sin editar archivos ni crear documentos ODD. ${EXPLORE_QUALITATIVE_FORMAT}`,
      opts?.handoffKey
    );
  }

  if (!shouldUseOdd) {
    return appendHandoffPointer(clean, opts?.handoffKey);
  }

  if (ODD_MENTION_RE.test(clean)) {
    return appendHandoffPointer(clean, opts?.handoffKey);
  }

  return appendHandoffPointer(
    `${clean}\n\n` +
      'Trabaja con enfoque ODD: explora primero el código relevante, crea o actualiza la especificación en `odd/tasks/<slug>.md` con specs verificables y tareas antes de editar código, y valida los cambios con pruebas.',
    opts?.handoffKey
  );
}

/**
 * Compacts long descriptions or prompts for concise spoken narration while
 * preserving full details in structured timeline receipts.
 */
export function compactSpokenPreview(text: string, maxChars: number = 80): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  const candidate = clean.slice(0, maxChars);
  const lastSpace = candidate.lastIndexOf(' ');
  return lastSpace > maxChars * 0.45 ? `${candidate.slice(0, lastSpace).trim()}…` : `${candidate.trim()}…`;
}

const VOICE_BRIEF_INTENT_RE =
  /\b(?:resumen|brief|briefing|qu[eé]\s+hizo\s+cada\s+agente|pendientes|morning\s+brief|evening\s+brief)\b/i;
const VOICE_REMINDER_INTENT_RE =
  /\b(?:recu[eé]rdame|recordatorio|av[ií]same\s+cuando|remind\s+me|set\s+(?:a\s+)?reminder)\b/i;

export function detectVoiceBriefOrReminderIntent(text: string): 'brief' | 'reminder' | null {
  const clean = text.trim();
  if (!clean) return null;
  if (VOICE_REMINDER_INTENT_RE.test(clean)) return 'reminder';
  if (VOICE_BRIEF_INTENT_RE.test(clean)) return 'brief';
  return null;
}

export function formatArgosBriefSpokenSummary(brief: ArgosBriefSnapshot): string {
  const parts: string[] = [];
  if (brief.donePerAgent.length > 0) {
    const agentSummaries = brief.donePerAgent
      .slice(0, 4)
      .map((g) => `${g.agentName}: ${g.totalDoneCount}`);
    parts.push(`Completado por agente (${agentSummaries.join(', ')})`);
  } else {
    parts.push('Sin acciones completadas recientes');
  }

  if (brief.readyToReview.length > 0) {
    parts.push(`${brief.readyToReview.length} listo para revisar`);
  }
  if (brief.needsYouBatch.length > 0) {
    parts.push(`${brief.needsYouBatch.length} decisiones esperando por vos`);
  }
  if (brief.pendingItems.totalCount > 0) {
    parts.push(`${brief.pendingItems.totalCount} pendientes consolidados`);
  }
  parts.push(`gasto acumulado $${brief.costSpent.totalUsd.toFixed(2)}`);
  return compactSpokenPreview(`${parts.join('. ')}.`, 240);
}

export async function fetchArgosBriefForVoice(
  period: ArgosBriefPeriod = 'on_demand',
): Promise<{ brief: ArgosBriefSnapshot | null; spokenSummary: string }> {
  const brief = await getArgosBrief({ period });
  if (!brief) {
    return {
      brief: null,
      spokenSummary: 'No hay datos recientes en el resumen de Argos todavía.',
    };
  }
  return {
    brief,
    spokenSummary: formatArgosBriefSpokenSummary(brief),
  };
}

export async function createArgosReminderFromVoice(params: {
  title: string;
  when?: string;
  targetThreadId?: string;
  conditionLabel?: string;
  ownerThreadId?: string;
  tier?: NotificationTier;
}): Promise<{ reminder: ReactiveReminderRecord; spokenConfirmation: string }> {
  const isCondition = Boolean(params.targetThreadId?.trim() || params.conditionLabel?.trim());
  const { reminder } = await createArgosReminder({
    ownerThreadId: params.ownerThreadId || 'argos-voice',
    kind: isCondition ? 'condition' : 'time',
    title: params.title,
    message: params.title,
    when: params.when,
    targetThreadId: params.targetThreadId,
    conditionLabel: params.conditionLabel,
    tier: params.tier ?? 'now',
    tzOffsetMinutes: -new Date().getTimezoneOffset(),
  });
  const spokenConfirmation =
    reminder.kind === 'condition'
      ? `Listo, te aviso cuando se cumpla: ${reminder.conditionLabel || reminder.title}.`
      : `Listo, agendé el recordatorio: ${reminder.title}.`;
  return { reminder, spokenConfirmation };
}
