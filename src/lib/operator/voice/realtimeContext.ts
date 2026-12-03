// Kite Code — Unified Realtime Voice Session Context & Tool Output Compactor (S4)
// Eliminates the split-brain between Argos and Realtime S2S by hydrating compact `kite-ctx`
// workspace + Live Work Radar instructions, bounding tool output JSON, and surfacing honest fallback notices.

import type { ActionReceipt, TurnContext } from '../contract';
import { loadOperatorConfig, loadZedMemoryNotes } from '../operatorConfig';
import { formatReactObservationBatch } from '../context/reactEnvelope';
import type { LiveWorkRadarSnapshot } from '../context/liveWorkRadar';

const MAX_REALTIME_INSTRUCTIONS_CHARS = 1800; // ~450 tokens
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 1800;

function formatCompactLines(items: string[], maxItems: number): string {
  return items.slice(0, maxItems).join('\n');
}

/**
 * Builds compact (`<= 450` tokens), Spanish voice-ready Realtime session instructions
 * carrying Argos persona, active workspace/branch, live running/waiting Agents & Threads,
 * workspace memory notes, and explicit tool coordination rules.
 */
export function buildRealtimeSessionInstructions(
  context?: TurnContext,
  radar?: LiveWorkRadarSnapshot | null
): string {
  let assistantName = 'Argos';
  let toneHint = 'Tono claro, cercano y conciso.';
  let callMeHint = '';
  let standingHint = '';

  try {
    const cfg = loadOperatorConfig();
    const p = cfg.persona;
    const rawName = p?.name?.trim();
    if (rawName && rawName.toLowerCase() !== 'zed' && rawName.toLowerCase() !== 'seth') {
      assistantName = rawName;
    }
    if (p?.builderCallMe?.trim()) {
      callMeHint = ` Llama al usuario "${p.builderCallMe.trim()}" cuando sea natural.`;
    }
    if (p?.tone === 'crisp' || p?.tone === 'direct') {
      toneHint = 'Tono breve, técnico y ejecutivo.';
    } else if (p?.tone === 'calm' || p?.tone === 'chill') {
      toneHint = 'Tono sereno, natural y conversacional.';
    }
    if (p?.standingInstructions?.trim()) {
      standingHint = ` Preferencias: ${p.standingInstructions.trim().slice(0, 180)}.`;
    }
  } catch {
    // Use defaults in tests or isolated environments
  }

  const sections: string[] = [
    `Eres ${assistantName}, el asistente de voz y coordinador en vivo de Kite Code. Habla siempre en español natural en respuestas breves (2 a 4 oraciones). ${toneHint}${callMeHint}${standingHint}`,
    'REGLAS DE VOZ Y TOOLS:\n' +
      '- Habla de forma cualitativa (comportamiento, causas y opciones concretas). Nunca leas en voz alta nombres de archivos, extensiones, rutas de disco, números de línea, UUIDs, hashes, sintaxis markdown ni "se editó el archivo X", salvo que el usuario pregunte explícitamente qué archivo es.\n' +
      '- Si el usuario pregunta cómo van los agentes, qué threads están corriendo o qué respondió alguien, llama a peek_work_status y resume brevemente quién sigue trabajando, quién espera confirmación y qué respondió cada uno.\n' +
      '- Si menciona un hilo o thread por tema/proveedor/estado, llama a search_threads para identificarlo rápido y ofrece abrirlo (navigate_view) o escribirle (launch_thread).\n' +
      '- Delega trabajo largo de código o análisis profundo con call_thinker_agent sin bloquear la charla; usa hang_up si se despide.',
  ];

  // Active workspace header
  const wsName = context?.workspaceName || 'Proyecto activo';
  const branchPart = context?.gitBranch ? ` (rama ${context.gitBranch})` : '';
  const modePart = context?.mode ? ` | Modo: ${context.mode}` : '';
  sections.push(`CONTEXTO ACTUAL:\n- Proyecto: ${wsName}${branchPart}${modePart}`);

  // Live Work Radar or TurnContext snapshot
  const liveBullets: string[] = [];
  if (radar && radar.all.length > 0) {
    for (const item of radar.all.slice(0, 6)) {
      const state = item.needsYou ? 'ESPERA CONFIRMACIÓN' : item.status;
      const detail = item.pendingQuestion
        ? ` (${item.pendingQuestion.slice(0, 80)})`
        : item.liveLine
          ? ` (${item.liveLine.slice(0, 80)})`
          : item.lastReplyPreview
            ? ` (respondió: ${item.lastReplyPreview.slice(0, 80)})`
            : '';
      liveBullets.push(`- ${item.kind} "${item.name}" [${item.provider}, ${state}]${detail}`);
    }
  } else {
    for (const ag of (context?.autonomousAgents || []).slice(0, 4)) {
      const state = ag.needsYou ? 'ESPERA CONFIRMACIÓN' : ag.status;
      const detail = ag.liveLine ? ` (${ag.liveLine.slice(0, 70)})` : '';
      liveBullets.push(`- agente "${ag.name}" [${ag.engine}, ${state}]${detail}`);
    }
    for (const th of (context?.activeThreads || []).slice(0, 4)) {
      const state = th.needsYou ? 'ESPERA CONFIRMACIÓN' : th.status;
      const detail = th.liveLine ? ` (${th.liveLine.slice(0, 70)})` : '';
      liveBullets.push(`- hilo "${th.title}" [${th.provider}, ${state}]${detail}`);
    }
    for (const sub of (context?.activeSubagents || []).slice(0, 3)) {
      liveBullets.push(`- subagente "${sub.role}" [${sub.provider}, ${sub.status}]`);
    }
  }

  if (liveBullets.length > 0) {
    sections.push(`ESTADO EN VIVO:\n${formatCompactLines(liveBullets, 6)}`);
  }

  // Short workspace-filtered memory notes
  try {
    const wsId = context?.workspaceId?.trim().toLowerCase();
    const wsLower = context?.workspaceName?.trim().toLowerCase();
    const notes = loadZedMemoryNotes()
      .filter((n) => {
        const nw = n.workspace?.trim().toLowerCase();
        return !nw || nw === wsId || nw === wsLower;
      })
      .slice(-3);
    if (notes.length > 0) {
      sections.push(`NOTAS:\n${notes.map((n) => `- ${n.content.slice(0, 100)}`).join('\n')}`);
    }
  } catch {
    // Ignore storage read issues in isolated test contexts
  }

  const combined = sections.join('\n\n');
  if (combined.length <= MAX_REALTIME_INSTRUCTIONS_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_REALTIME_INSTRUCTIONS_CHARS - 1).trimEnd()}…`;
}

/**
 * Formats and bounds tool execution payloads returned to Realtime S2S providers
 * (`<= 1800` chars) so the voice model receives rich summaries without raw JSON bloat.
 */
export function formatRealtimeToolOutput(
  toolName: string,
  payload: Record<string, unknown>,
  maxChars: number = DEFAULT_MAX_TOOL_OUTPUT_CHARS
): string {
  const direct = JSON.stringify(payload);
  if (direct.length <= maxChars) {
    return direct;
  }

  const receipts = Array.isArray(payload.receipts)
    ? (payload.receipts as ActionReceipt[])
    : [];
  const compactSummary =
    receipts.length > 0
      ? formatReactObservationBatch(receipts, Math.max(120, Math.floor((maxChars - 220) / 4)))
      : typeof payload.reply === 'string'
        ? payload.reply.slice(0, maxChars - 160)
        : direct.slice(0, maxChars - 160);

  const compactPayload: Record<string, unknown> = {
    ok: payload.ok !== false,
    tool: toolName,
    ...(typeof payload.reply === 'string' && payload.reply.trim()
      ? { reply: payload.reply.trim().slice(0, 420) }
      : {}),
    ...(typeof payload.status === 'string' ? { status: payload.status } : {}),
    summary: compactSummary,
    truncated: true,
  };

  const compactJson = JSON.stringify(compactPayload);
  if (compactJson.length <= maxChars) {
    return compactJson;
  }
  return JSON.stringify({
    ok: payload.ok !== false,
    tool: toolName,
    summary: compactSummary.slice(0, Math.max(120, maxChars - 120)),
    truncated: true,
  });
}

/**
 * Converts Realtime transport fallback reasons into honest, concise Spanish notices
 * surfaced in the Voice Mode UI instead of silent downgrades.
 */
export function describeRealtimeFallbackReasonEs(reason?: string): string {
  const norm = (reason || '').trim().toLowerCase();
  if (!norm || norm === 'realtime_unavailable') {
    return 'Modo Realtime no disponible; usando voz asistida (Cascaded).';
  }
  if (norm.includes('missing') && (norm.includes('key') || norm.includes('cred'))) {
    return 'Falta la API key de Realtime; usando voz asistida (Cascaded).';
  }
  if (norm.includes('401') || norm.includes('403') || norm.includes('unauth')) {
    return 'Credenciales de Realtime rechazadas; usando voz asistida (Cascaded).';
  }
  if (norm.includes('tauri_runtime_unavailable')) {
    return 'Modo Realtime requiere escritorio nativo; usando voz asistida.';
  }
  if (norm.includes('timeout') || norm.includes('network') || norm.includes('connect') || norm.includes('socket')) {
    return 'No se pudo conectar al servidor Realtime; usando voz asistida (Cascaded).';
  }
  return 'Realtime no respondió; usando voz asistida (Cascaded).';
}
