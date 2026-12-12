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
import {
  approveMandate,
  listMandates,
  rejectMandate,
  type MandateRecord,
} from '../../../ipc/mandates';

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
const TERMINAL_BRIEF_EXCLUSION_RE = /\b(?:terminal|terminales|consola|consolas)\b/i;
const VOICE_REMINDER_INTENT_RE =
  /\b(?:recu[eé]rdame|record[aá]me|recordatorio|av[ií]same\s+cuando|remind\s+me|set\s+(?:a\s+)?reminder)\b/i;
const VOICE_MANDATE_WORD_RE = /\bmandatos?\b|\bmandates?\b/i;
const VOICE_MANDATE_APPROVE_RE =
  /\b(?:autoriz(?:a|ar|á)|aprueb(?:a|o)|aprob(?:a|ar|á)|reanud(?:a|ar|á)|authori[sz]e|approve|resume)\b/i;
const VOICE_MANDATE_REJECT_RE =
  /\b(?:rechaz(?:a|ar|á)|declin(?:a|ar|á)|cancel(?:a|ar|á)|reject|decline|cancel)\b/i;

export function detectVoiceBriefOrReminderIntent(text: string): 'brief' | 'reminder' | null {
  const clean = text.trim();
  if (!clean) return null;
  if (VOICE_REMINDER_INTENT_RE.test(clean)) return 'reminder';
  if (VOICE_BRIEF_INTENT_RE.test(clean) && !TERMINAL_BRIEF_EXCLUSION_RE.test(clean)) {
    return 'brief';
  }
  return null;
}

export function parseVoiceBriefPeriod(text: string): ArgosBriefPeriod {
  const lower = text.toLowerCase();
  if (/\b(?:ma[nñ]ana|morning|matinal)\b/i.test(lower)) return 'morning';
  if (/\b(?:tarde|noche|evening|nocturno)\b/i.test(lower)) return 'evening';
  return 'on_demand';
}

export function parseVoiceReminderRequest(text: string): {
  title: string;
  when?: string;
  targetThreadId?: string;
  conditionLabel?: string;
} {
  const clean = text.trim();
  const condMatch = clean.match(
    /(?:av[ií]same\s+cuando|cuando)\s+(?:termine|finalice|se\s+complete)\s+(.+)/i,
  );
  if (condMatch) {
    const condBody = condMatch[1].trim();
    const threadMatch = condBody.match(/\b(thread-[a-z0-9_-]+)\b/i);
    const title = condBody.replace(/\b(?:el\s+)?hilo\s+/i, '').trim() || clean;
    return {
      title,
      targetThreadId: threadMatch ? threadMatch[1] : undefined,
      conditionLabel: condBody,
    };
  }

  let body = clean
    .replace(
      /^(?:por\s+favor\s+)?(?:recu[eé]rdame|record[aá]me|agend(?:a|á)\s+un\s+recordatorio|cre(?:a|á)\s+un\s+recordatorio|pon(?:e|é)\s+un\s+recordatorio|recordatorio|remind\s+me|set\s+(?:a\s+)?reminder)\s*(?:que|de|para|to)?\s*/i,
      '',
    )
    .trim();

  const whenMatch = body.match(
    /\b((?:pasado\s+ma[nñ]ana|ma[nñ]ana|hoy|tomorrow|today)(?:\s+(?:a\s+las?|at)\s+\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|hs|horas?))?)?|(?:en|in)\s+\d+\s+(?:min(?:uto)?s?|hora?s?|hour?s?|d[ií]as?|days?)|(?:a\s+las?|at)\s+\d{1,2}(?::\d{2})?(?:\s*(?:am|pm|hs|horas?))?)\b/i,
  );
  let when: string | undefined;
  if (whenMatch) {
    when = whenMatch[1].trim();
    body = body
      .replace(whenMatch[0], ' ')
      .replace(/^\s*(?:a|de|para|que|to)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return {
    title: body || clean,
    when: when || 'en 30 minutos',
  };
}

export interface VoiceMandateIntent {
  kind: 'list' | 'approve' | 'reject';
  targetQuery?: string;
}

export function detectVoiceMandateIntent(text: string): VoiceMandateIntent | null {
  const clean = text.trim();
  if (!clean || !VOICE_MANDATE_WORD_RE.test(clean)) return null;

  const afterMandateMatch = clean.match(/\bmandatos?\b\s+(.+)$/i) ?? clean.match(/\bmandates?\b\s+(.+)$/i);
  const candidateQuery = afterMandateMatch?.[1]
    ?.replace(/^(?:llamado|titulado|de|el|la|named|called)\s+/i, '')
    .trim();
  const isGenericTail =
    !candidateQuery ||
    /^(?:pendientes?|propuestos?|pausados?|para\s+aprobar|activos?|pending|proposed)$/i.test(
      candidateQuery,
    );
  const targetQuery = isGenericTail ? undefined : candidateQuery;

  if (VOICE_MANDATE_REJECT_RE.test(clean)) {
    return { kind: 'reject', targetQuery };
  }
  if (VOICE_MANDATE_APPROVE_RE.test(clean)) {
    return { kind: 'approve', targetQuery };
  }
  return { kind: 'list', targetQuery };
}

function resolveMandateByQuery(
  pending: MandateRecord[],
  targetQuery?: string,
): { match: MandateRecord | null; ambiguous: boolean } {
  if (pending.length === 0) return { match: null, ambiguous: false };
  const query = targetQuery?.trim().toLowerCase();
  if (!query) {
    if (pending.length === 1) return { match: pending[0], ambiguous: false };
    return { match: null, ambiguous: true };
  }
  const exact = pending.find(
    (m) => m.id.toLowerCase() === query || m.title.trim().toLowerCase() === query,
  );
  if (exact) return { match: exact, ambiguous: false };
  const partial = pending.filter(
    (m) =>
      m.title.toLowerCase().includes(query) ||
      m.scope.toLowerCase().includes(query) ||
      m.id.toLowerCase().includes(query),
  );
  if (partial.length === 1) return { match: partial[0], ambiguous: false };
  if (partial.length > 1) return { match: null, ambiguous: true };
  return { match: null, ambiguous: false };
}

export async function fetchPendingMandatesForVoice(): Promise<{
  mandates: MandateRecord[];
  spokenSummary: string;
}> {
  const res = await listMandates();
  const pending = Array.isArray(res?.mandates)
    ? res.mandates.filter((m) => m.status === 'proposed' || m.status === 'paused_budget')
    : [];
  if (pending.length === 0) {
    return {
      mandates: [],
      spokenSummary: 'No hay mandatos pendientes de autorización.',
    };
  }
  const titles = pending
    .slice(0, 3)
    .map((m) => m.title)
    .join(', ');
  const suffix = pending.length > 3 ? ` y ${pending.length - 3} más` : '';
  return {
    mandates: pending,
    spokenSummary: compactSpokenPreview(
      `Tenés ${pending.length} mandato${pending.length === 1 ? '' : 's'} pendiente${pending.length === 1 ? '' : 's'}: ${titles}${suffix}.`,
      220,
    ),
  };
}

export async function authorizeMandateFromVoice(
  targetQuery?: string,
): Promise<{ mandate: MandateRecord | null; spokenConfirmation: string }> {
  const res = await listMandates();
  const pending = Array.isArray(res?.mandates)
    ? res.mandates.filter((m) => m.status === 'proposed' || m.status === 'paused_budget')
    : [];
  if (pending.length === 0) {
    return {
      mandate: null,
      spokenConfirmation: 'No hay ningún mandato pendiente o pausado para autorizar.',
    };
  }
  const { match, ambiguous } = resolveMandateByQuery(pending, targetQuery);
  if (!match) {
    if (ambiguous) {
      const names = pending
        .slice(0, 3)
        .map((m) => m.title)
        .join(', ');
      return {
        mandate: null,
        spokenConfirmation: `Hay ${pending.length} mandatos pendientes (${names}). Decime cuál querés autorizar.`,
      };
    }
    return {
      mandate: null,
      spokenConfirmation: `No encontré un mandato pendiente que coincida con "${targetQuery}".`,
    };
  }
  const approved = await approveMandate({ id: match.id });
  const updated = approved?.mandate ?? match;
  return {
    mandate: updated,
    spokenConfirmation: `Listo, autoricé el mandato "${updated.title}".`,
  };
}

export async function declineMandateFromVoice(
  targetQuery?: string,
): Promise<{ mandate: MandateRecord | null; spokenConfirmation: string }> {
  const res = await listMandates();
  const pending = Array.isArray(res?.mandates)
    ? res.mandates.filter((m) => m.status === 'proposed' || m.status === 'paused_budget')
    : [];
  if (pending.length === 0) {
    return {
      mandate: null,
      spokenConfirmation: 'No hay ningún mandato pendiente para rechazar.',
    };
  }
  const { match, ambiguous } = resolveMandateByQuery(pending, targetQuery);
  if (!match) {
    if (ambiguous) {
      const names = pending
        .slice(0, 3)
        .map((m) => m.title)
        .join(', ');
      return {
        mandate: null,
        spokenConfirmation: `Hay ${pending.length} mandatos pendientes (${names}). Decime cuál querés rechazar.`,
      };
    }
    return {
      mandate: null,
      spokenConfirmation: `No encontré un mandato pendiente que coincida con "${targetQuery}".`,
    };
  }
  const rejected = await rejectMandate({ id: match.id });
  const updated = rejected?.mandate ?? match;
  return {
    mandate: updated,
    spokenConfirmation: `Listo, rechacé el mandato "${updated.title}".`,
  };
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
