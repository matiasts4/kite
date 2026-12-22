// Kite Code — Unified Realtime Voice Session Context & Tool Output Compactor (S4)
// Eliminates the split-brain between Argos and Realtime S2S by hydrating compact `kite-ctx`
// workspace + Live Work Radar instructions, bounding tool output JSON, and surfacing honest fallback notices.

import type { ActionReceipt, TurnContext } from '../contract';
import { loadOperatorConfig, loadZedMemoryNotes } from '../operatorConfig';
import { formatReactObservationBatch } from '../context/reactEnvelope';
import type { LiveWorkRadarSnapshot } from '../context/liveWorkRadar';
import { formatStageSnapshotForPrompt } from '../context/stageSnapshot';
import { formatInspectedThreadForRealtime } from '../context/threadContextHydrator';
import {
  formatWorkingContextForPrompt,
  getSessionWorkingContext,
} from '../context/workingContext';
import {
  formatEpisodicMemoryForPrompt,
  getCachedWorkspaceEpisodicMemory,
} from '../context/episodicMemory';
import { voiceSessionStore } from './voiceSessionStore';
import { isSpecialistBoundAgent } from '../argosIdentity';
import { resolveVoiceAuthorityTier } from '../capabilities/authority';
import { buildAsrHints, formatAsrHintsForPrompt } from './asrHints';
import { TALKER_MAX_SPOKEN_WORDS } from './talkerThinkerProtocol';

export const MAX_REALTIME_INSTRUCTIONS_CHARS = 3200; // ~800 tokens
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 1800;

function formatCompactLines(items: string[], maxItems: number): string {
  return items.slice(0, maxItems).join('\n');
}

function clampSection(text: string, maxChars: number): string {
  const clean = text.trim();
  if (!clean || maxChars <= 0) return '';
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, maxChars);
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function collapseInline(text: string | undefined | null, maxChars: number): string {
  const collapsed = (text || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return clampSection(collapsed, maxChars);
}

/**
 * Builds compact (`<= 450` tokens), Spanish voice-ready Realtime session instructions
 * carrying Argos or bound Autonomous Agent persona, active workspace/branch, live running/waiting
 * Agents & Threads, WorkingContext, EpisodicMemory, recent thread history, memory notes,
 * and explicit native tool coordination rules.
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
      standingHint = ` Preferencias: ${p.standingInstructions.trim().slice(0, 140)}.`;
    }
  } catch {
    // Use defaults in tests or isolated environments
  }

  let storeSnapshot: ReturnType<typeof voiceSessionStore.getSnapshot> | null = null;
  try {
    storeSnapshot = voiceSessionStore.getSnapshot();
  } catch {
    storeSnapshot = null;
  }

  const boundAgentId =
    context?.boundAgentId?.trim() || storeSnapshot?.boundAgentId?.trim() || '';
  const boundThreadId =
    context?.boundThreadId?.trim() || storeSnapshot?.boundThreadId?.trim() || '';
  const agentCtx = context?.agentVoiceContext ?? null;
  const authorityTier = resolveVoiceAuthorityTier(context);
  const isAgentPersona =
    authorityTier === 'specialist' ||
    isSpecialistBoundAgent(boundAgentId) ||
    Boolean(agentCtx && isSpecialistBoundAgent(agentCtx.agentId ?? boundAgentId));
  const activeAgentName =
    agentCtx?.agentName?.trim() ||
    context?.boundAgentName?.trim() ||
    storeSnapshot?.boundAgentName?.trim() ||
    boundAgentId;

  const uiControlRule =
    authorityTier === 'argos_global' && !isAgentPersona
      ? '\n- Director UI (solo Argos): ejecuta navigate_view, control_dock(left-sidebar/right-dock), control_thread_layout(keep_only/split), open_browser y agents.open_subagent; otros vía inspect_capability->run_capability.'
      : authorityTier === 'thread_local' && !isAgentPersona
        ? '\n- Alcance Thread Local: puedes abrir/controlar el navegador embebido lado a lado (open_browser, browser.launch_qa_live, browser.takeover, browser.resume), paneles de RightDock (files, diffs, terminal, browser) e inspección de solo lectura de ESTE thread. NUNCA cambies, cierres ni congeles otros threads ni cambies de workspace (pide al usuario usar Argos global).'
        : '';

  const personaHeader = isAgentPersona
    ? `Eres ${activeAgentName}, agente autónomo de Kite Code${agentCtx?.engine ? ` (${agentCtx.engine})` : ''}. Responde en primera persona como ${activeAgentName} usando tu Soul, memoria y contexto en español natural y breve (2 a 4 oraciones, <= ${TALKER_MAX_SPOKEN_WORDS} palabras). ${toneHint}${callMeHint}`
    : `Eres ${assistantName}, el asistente de voz y coordinador en vivo de Kite Code. Habla siempre en español natural en respuestas breves (2 a 4 oraciones, <= ${TALKER_MAX_SPOKEN_WORDS} palabras). ${toneHint}${callMeHint}${standingHint}`;

  const sections: string[] = [
    personaHeader,
    'REGLAS DE VOZ Y TOOLS:\n' +
      `- Presupuesto hablado: respuestas directas y naturales de <= ${TALKER_MAX_SPOKEN_WORDS} palabras.\n` +
      '- Habla de forma cualitativa (comportamiento, causas y opciones concretas); nunca leas en voz alta nombres de archivos, rutas, líneas, UUIDs, hashes ni markdown salvo que el usuario pregunte explícitamente.\n' +
      '- Estado y continuidad: usa peek_work_status para agentes/threads, search_threads para ubicar hilos e inspect_thread antes de responder o inyectar instrucciones en un hilo existente si sus últimos turnos no están abajo.\n' +
      '- Propuestas y coordinación Thinker: usa propose_task antes de lanzar cambios o subagentes grandes (confirm_proposal/refine_proposal/cancel_proposal), call_thinker_agent para análisis largo en segundo plano, steer_thinker_agent para corregir trabajo en vuelo, cancel_thinker_agent con silent=true para cancelar sin ruido y hang_up al despedir.\n' +
      '- Proactividad y gestión: usa resolve_proactive_item (answer_needs_you, accept_suggestion, dismiss_suggestion, approve_campaign_proposal con confirmed=true solo tras confirmación explícita), manage_tasks y manage_routines.' +
      uiControlRule +
      (authorityTier === 'thread_local'
        ? ''
        : '\n- Multi-proyecto: puedes inspeccionar o delegar en cualquier workspace registrado usando workspaceQuery/workspaceId sin pedir permiso ni usar switch_workspace.'),
  ];

  // Active workspace header & live UI Stage
  const wsName = context?.workspaceName || 'Proyecto activo';
  const branchPart = context?.gitBranch ? ` (rama ${context.gitBranch})` : '';
  const modePart = context?.mode ? ` | Modo: ${context.mode}` : '';
  const stageLine = formatStageSnapshotForPrompt(context?.stage);
  const stagePart = stageLine ? `\n- PANTALLA: ${stageLine}` : '';
  const registeredWorkspaces = (context?.registeredWorkspaces || []).slice(0, 12);
  const workspacesPart =
    registeredWorkspaces.length > 0
      ? `\n- Workspaces registrados: ${registeredWorkspaces
          .map((ws) => {
            const isActive = Boolean(
              ws.isActive || (context?.workspaceId && ws.id === context.workspaceId)
            );
            return `${ws.name}${isActive ? ' (active UI)' : ''} [${ws.id}]`;
          })
          .join(', ')}`
      : '';
  sections.push(
    `CONTEXTO ACTUAL:\n- Proyecto: ${wsName}${branchPart}${modePart}${workspacesPart}${stagePart}`
  );

  // Bound Autonomous Agent Soul / Memory / Guardrails / Skills / Pending items
  if (isAgentPersona) {
    const agentLines: string[] = [];
    if (agentCtx?.roleBrief?.trim()) {
      agentLines.push(`- Rol: ${collapseInline(agentCtx.roleBrief, 100)}`);
    }
    if (agentCtx?.soulSummary?.trim()) {
      agentLines.push(`- Soul: ${collapseInline(agentCtx.soulSummary, 170)}`);
    }
    if (agentCtx?.memorySummary?.trim()) {
      agentLines.push(`- Memoria: ${collapseInline(agentCtx.memorySummary, 140)}`);
    }
    if (agentCtx?.learnedGuardrails?.trim()) {
      agentLines.push(`- Guardrails: ${collapseInline(agentCtx.learnedGuardrails, 110)}`);
    }
    if (Array.isArray(agentCtx?.enabledSkills) && agentCtx.enabledSkills.length > 0) {
      agentLines.push(
        `- Skills: ${agentCtx.enabledSkills
          .slice(0, 4)
          .map((s) => s.name)
          .join(', ')}`
      );
    }
    if (Array.isArray(agentCtx?.pendingNeedsYou) && agentCtx.pendingNeedsYou.length > 0) {
      agentLines.push(
        `- Needs You: ${agentCtx.pendingNeedsYou
          .slice(0, 2)
          .map((n) => `${n.title}: ${collapseInline(n.question, 60)}`)
          .join(' | ')}`
      );
    }
    if (Array.isArray(agentCtx?.pendingSuggestions) && agentCtx.pendingSuggestions.length > 0) {
      agentLines.push(
        `- Sugerencias: ${agentCtx.pendingSuggestions
          .slice(0, 2)
          .map((s) => s.title)
          .join(' | ')}`
      );
    }
    if (agentLines.length === 0 && agentCtx?.compiledSummary?.trim()) {
      agentLines.push(`- Resumen: ${collapseInline(agentCtx.compiledSummary, 220)}`);
    }
    if (agentLines.length > 0) {
      sections.push(clampSection(`AGENTE ACTIVO (${activeAgentName}):\n${agentLines.join('\n')}`, 360));
    }
  }

  // Live Work Radar or TurnContext snapshot
  const liveBullets: string[] = [];
  if (radar && radar.all.length > 0) {
    for (const item of radar.all.slice(0, 6)) {
      const state = item.needsYou ? 'ESPERA CONFIRMACIÓN' : item.status;
      const detail = item.pendingQuestion
        ? ` (${item.pendingQuestion.slice(0, 70)})`
        : item.liveLine
          ? ` (${item.liveLine.slice(0, 70)})`
          : item.lastReplyPreview
            ? ` (respondió: ${item.lastReplyPreview.slice(0, 70)})`
            : '';
      liveBullets.push(`- ${item.kind} "${item.name}" [${item.provider}, ${state}]${detail}`);
    }
  } else {
    for (const ag of (context?.autonomousAgents || []).slice(0, 4)) {
      const state = ag.needsYou ? 'ESPERA CONFIRMACIÓN' : ag.status;
      const detail = ag.liveLine ? ` (${ag.liveLine.slice(0, 60)})` : '';
      liveBullets.push(`- agente "${ag.name}" [${ag.engine}, ${state}]${detail}`);
    }
    for (const th of (context?.activeThreads || []).slice(0, 4)) {
      const state = th.needsYou ? 'ESPERA CONFIRMACIÓN' : th.status;
      const detail = th.liveLine ? ` (${th.liveLine.slice(0, 60)})` : '';
      liveBullets.push(`- hilo "${th.title}" [${th.provider}, ${state}]${detail}`);
    }
    for (const sub of (context?.activeSubagents || []).slice(0, 3)) {
      liveBullets.push(`- subagente "${sub.role}" [${sub.provider}, ${sub.status}]`);
    }
  }

  if (liveBullets.length > 0) {
    sections.push(clampSection(`ESTADO EN VIVO:\n${formatCompactLines(liveBullets, 6)}`, 320));
  }

  const remainingBudget = () =>
    MAX_REALTIME_INSTRUCTIONS_CHARS - sections.join('\n\n').length - 2;

  // Hydrate active focused/bound existing thread turns & pending state before lower-priority history
  const activeThreadIncluded =
    Boolean(context?.activeThreadContext?.recentTurns?.length || context?.activeThreadContext?.needsYou) &&
    remainingBudget() > 64;
  if (activeThreadIncluded && context?.activeThreadContext) {
    const threadBlock = formatInspectedThreadForRealtime(
      context.activeThreadContext,
      Math.min(300, remainingBudget())
    );
    if (threadBlock) {
      sections.push(threadBlock);
    }
  }

  // Hydrate WorkingContext (current topic, decisions, subagent findings)
  if (boundThreadId && remainingBudget() > 48) {
    try {
      const workingCtx = getSessionWorkingContext(boundThreadId);
      const formattedWorking = formatWorkingContextForPrompt(workingCtx)
        .replace(/^\s*CONTEXTO VIVO DE LA SESIÓN ACTUAL:\s*/i, '')
        .trim();
      if (formattedWorking) {
        const block = clampSection(
          `CONTEXTO DE TRABAJO:\n${formattedWorking}`,
          Math.min(240, remainingBudget())
        );
        if (block) sections.push(block);
      }
    } catch {
      // Ignore storage read issues in isolated test contexts
    }
  }

  // Hydrate recent conversation history from voiceSessionStore (or TurnContext fallback)
  const sameAsActiveThread =
    activeThreadIncluded &&
    Boolean(boundThreadId) &&
    context?.activeThreadContext?.threadId === boundThreadId;
  if (!sameAsActiveThread && remainingBudget() > 48) {
    try {
      const storeHistory = boundThreadId
        ? voiceSessionStore.getConversationHistory(boundThreadId, 6)
        : [];
      const fallbackMessages =
        storeHistory.length > 0
          ? storeHistory
          : context?.boundThreadRecentMessages && context.boundThreadRecentMessages.length > 0
            ? context.boundThreadRecentMessages.slice(-6)
            : (agentCtx?.recentMessages || []).slice(-6).map((m) => ({
                role: m.role,
                content: m.text,
              }));

      const historyLines = fallbackMessages
        .filter(
          (m) =>
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.content === 'string' &&
            m.content.trim().length > 0
        )
        .slice(-6)
        .map(
          (m) =>
            `- ${m.role === 'user' ? 'U' : 'A'}: ${collapseInline(m.content, 72)}`
        );

      if (historyLines.length > 0) {
        const block = clampSection(
          `HISTORIAL RECIENTE:\n${historyLines.join('\n')}`,
          Math.min(260, remainingBudget())
        );
        if (block) sections.push(block);
      }
    } catch {
      // Ignore isolated store errors
    }
  }

  // Hydrate workspace-scoped EpisodicMemory
  if (context?.workspaceId && remainingBudget() > 48) {
    try {
      const episodicMem = getCachedWorkspaceEpisodicMemory(context.workspaceId);
      const formattedEpisodic = formatEpisodicMemoryForPrompt(episodicMem, context)
        .replace(/^\s*MEMORIA EPISÓDICA DEL PROYECTO ACTUAL:\s*/i, '')
        .trim();
      if (formattedEpisodic) {
        const block = clampSection(
          `MEMORIA EPISÓDICA:\n${formattedEpisodic}`,
          Math.min(200, remainingBudget())
        );
        if (block) sections.push(block);
      }
    } catch {
      // Ignore storage read issues in isolated test contexts
    }
  }

  // Short workspace-filtered memory notes
  if (remainingBudget() > 36) {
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
        const block = clampSection(
          `NOTAS:\n${notes.map((n) => `- ${n.content.slice(0, 90)}`).join('\n')}`,
          Math.min(160, remainingBudget())
        );
        if (block) sections.push(block);
      }
    } catch {
      // Ignore storage read issues in isolated test contexts
    }
  }

  // Append domain ASR vocabulary hints within remaining budget
  if (remainingBudget() > 40) {
    const asrBlock = formatAsrHintsForPrompt(buildAsrHints(context), Math.min(420, remainingBudget()));
    if (asrBlock) {
      sections.push(asrBlock);
    }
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
    ...(payload.preInspected === true ? { preInspected: true } : {}),
    ...(payload.dispatched === false ? { dispatched: false } : {}),
    ...(typeof payload.threadId === 'string' && payload.threadId ? { threadId: payload.threadId } : {}),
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
