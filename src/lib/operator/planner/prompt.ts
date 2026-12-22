// Kite Code — Operator System Prompt Builder (Argos)
// Splits static cacheable Argos instructions (`messages[0]` prefix) from dynamic workspace context tail
// compressed with `kite-ctx` (`< 250 tokens`) and consultative multi-turn proposal state.

import type { TurnContext } from '../contract';
import type { ConsultChatsResult } from '../chatIndex';
import { cleanAgentTitle } from '../../agentNames';
import { ARGOS_PRIMARY_AGENT_ID } from '../argosIdentity';
import { loadOperatorConfig, loadZedMemoryNotes, type ZedMemoryNote } from '../operatorConfig';
import { ctxClient } from '../context/ctxClient';
import { formatStageSnapshotForPrompt } from '../context/stageSnapshot';
import { buildCapabilityIndexPrompt } from '../capabilities/registry';
import { formatWorkspaceRosterForPrompt } from '../context/workspaceSnapshot';
import { formatInspectedThreadContextForPrompt } from '../context/threadContextHydrator';
import {
  formatEpisodicMemoryForPrompt,
  getCachedWorkspaceEpisodicMemory,
} from '../context/episodicMemory';
import {
  formatWorkingContextForPrompt,
  getSessionWorkingContext,
  type SessionWorkingContext,
} from '../context/workingContext';
import {
  voiceSessionStore,
  type DraftTaskProposal,
  type PendingDisambiguationState,
} from '../voice/voiceSessionStore';
import { getLastAttachedContextSnapshot } from '../voice/companionTransfer';
import { resolveVoiceAuthorityTier } from '../capabilities/authority';
import { buildAsrHints, formatAsrHintsForPrompt } from '../voice/asrHints';
import { TALKER_MAX_SPOKEN_WORDS } from '../voice/talkerThinkerProtocol';

const COMPANION_SNAPSHOT_MAX_AGE_MS = 300_000;

function trimClean(value: string | undefined | null, maxChars: number): string {
  const collapsed = (value || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  if (maxChars <= 1) return collapsed.slice(0, Math.max(0, maxChars));
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

function buildActiveAutonomousAgentSection(context?: TurnContext): string {
  const boundAgentId = context?.boundAgentId?.trim() || '';
  const ag = context?.agentVoiceContext ?? null;
  if (!boundAgentId && !ag) return '';

  const agentName =
    ag?.agentName?.trim() ||
    context?.boundAgentName?.trim() ||
    boundAgentId ||
    'Agente Autónomo';

  const isArgosPrimary = boundAgentId === ARGOS_PRIMARY_AGENT_ID;
  const lines: string[] = [
    `Identidad activa: "${agentName}"${ag?.engine ? ` (Motor: ${ag.engine})` : ''}${boundAgentId ? ` [ID: ${boundAgentId}]` : ''}.`,
    `INSTRUCCIÓN DE PERSONA: En este turno responde EN PRIMERA PERSONA COMO "${agentName}" usando tu Soul, rol, memoria, skills habilitadas, guardrails aprendidos e historial de este hilo, en lugar de hablar como el coordinador genérico Argos. Conserva el control directo de las acciones del workspace y del formato JSON/tools requerido cuando el usuario te pida ejecutar algo.`,
    ...(isArgosPrimary
      ? []
      : [
          'RESTRICCIÓN DE ALCANCE: Como Agente Autónomo vinculado NO tenés acceso de Director global de interfaz (stage, dock, browser, control_dock, control_thread_layout, navigate_view ni packs UI están deshabilitados).',
        ]),
  ];

  if (ag?.roleBrief?.trim()) {
    lines.push(`Rol: ${trimClean(ag.roleBrief, 260)}`);
  }
  if (ag?.soulSummary?.trim()) {
    lines.push(`Soul / Identidad: ${trimClean(ag.soulSummary, 550)}`);
  }
  if (ag?.memorySummary?.trim()) {
    lines.push(`Memoria del agente: ${trimClean(ag.memorySummary, 550)}`);
  }
  if (ag?.learnedGuardrails?.trim()) {
    lines.push(`Guardrails aprendidos: ${trimClean(ag.learnedGuardrails, 380)}`);
  }
  if (Array.isArray(ag?.enabledSkills) && ag.enabledSkills.length > 0) {
    const skillsText = ag.enabledSkills
      .slice(0, 8)
      .map((s) => (s.description ? `${s.name} (${trimClean(s.description, 80)})` : s.name))
      .join(' | ');
    lines.push(`Skills habilitadas: ${skillsText}`);
  }
  if (Array.isArray(ag?.pendingNeedsYou) && ag.pendingNeedsYou.length > 0) {
    lines.push(
      `Needs You pendientes (${ag.pendingNeedsYou.length}):\n${ag.pendingNeedsYou
        .slice(0, 5)
        .map((n) => `- [${n.id}] ${n.title}: ${trimClean(n.question, 140)}`)
        .join('\n')}`
    );
  }
  if (Array.isArray(ag?.pendingSuggestions) && ag.pendingSuggestions.length > 0) {
    lines.push(
      `Sugerencias pendientes (${ag.pendingSuggestions.length}):\n${ag.pendingSuggestions
        .slice(0, 5)
        .map((s) => `- [${s.id}] ${s.title}${s.why ? ` (${trimClean(s.why, 120)})` : ''}`)
        .join('\n')}`
    );
  }
  if (Array.isArray(ag?.recentMessages) && ag.recentMessages.length > 0) {
    const recentLines = ag.recentMessages
      .filter((m) => m && typeof m.text === 'string' && m.text.trim().length > 0)
      .slice(-6)
      .map((m) => `- ${m.role === 'user' ? 'Usuario' : agentName}: ${trimClean(m.text, 240)}`);
    if (recentLines.length > 0) {
      lines.push(`Mensajes recientes del agente en este hilo:\n${recentLines.join('\n')}`);
    }
  }
  if (ag?.compiledSummary?.trim()) {
    lines.push(`Resumen compilado: ${trimClean(ag.compiledSummary, 600)}`);
  }

  return `\n\n## Active Autonomous Agent Context\n${lines.join('\n')}`;
}

function buildBoundThreadRecentMessagesSection(context?: TurnContext): string {
  if (context?.agentVoiceContext?.recentMessages?.length) return '';
  if (context?.activeThreadContext?.recentTurns?.length) return '';
  const messages = context?.boundThreadRecentMessages;
  if (!Array.isArray(messages) || messages.length === 0) return '';

  const formatted = messages
    .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
    .slice(-6)
    .map((m) => `- ${m.role === 'user' ? 'Usuario' : 'Asistente'}: ${trimClean(m.content, 240)}`);

  if (formatted.length === 0) return '';
  return `\n\n## Bound Thread Recent Messages\n${formatted.join('\n')}`;
}

function buildCompanionVisualContextSection(context?: TurnContext): string {
  const attached = getLastAttachedContextSnapshot();
  if (!attached || !attached.summaryText?.trim()) return '';
  const ageMs = Date.now() - attached.timestamp;
  if (!Number.isFinite(ageMs) || ageMs > COMPANION_SNAPSHOT_MAX_AGE_MS || ageMs < -60_000) {
    return '';
  }
  if (
    attached.boundThreadId &&
    context?.boundThreadId &&
    attached.boundThreadId !== context.boundThreadId
  ) {
    return '';
  }
  return `\n\n## Companion Visual Context\n${trimClean(attached.summaryText, 540)}`;
}

function filterMemoryNotesForWorkspace(
  notes: ZedMemoryNote[],
  context?: TurnContext
): ZedMemoryNote[] {
  const wsId = context?.workspaceId?.trim().toLowerCase();
  const wsName = context?.workspaceName?.trim().toLowerCase();
  if (!wsId && !wsName) return notes;

  return notes.filter((note) => {
    const noteWs = note.workspace?.trim().toLowerCase();
    // Unscoped/global notes stay available; workspace-tagged notes MUST match the active project.
    if (!noteWs) return true;
    return noteWs === wsId || noteWs === wsName;
  });
}

function buildPersonaSection(): { assistantName: string; personaBlock: string } {
  try {
    const config = loadOperatorConfig();
    const p = config.persona;
    const rawName = p?.name?.trim();
    const assistantName =
      rawName && rawName.toLowerCase() !== 'zed' ? rawName : 'Argos';
    const parts: string[] = [];
    if (p?.builderCallMe?.trim()) {
      parts.push(`Dirígete al usuario como "${p.builderCallMe.trim()}" cuando sea natural.`);
    }
    if (p?.tone) {
      const toneMap: Record<string, string> = {
        calm: 'Tono sereno, claro y directo.',
        crisp: 'Tono ágil, técnico y sin relleno.',
        warm: 'Tono cercano, colaborativo y natural.',
        direct: 'Tono breve, ejecutivo y orientado a la acción.',
        chill: 'Tono relajado, conversacional y claro.',
      };
      if (toneMap[p.tone]) parts.push(toneMap[p.tone]);
    }
    if (p?.standingInstructions?.trim()) {
      parts.push(`Preferencias del usuario: ${p.standingInstructions.trim().slice(0, 320)}`);
    }
    return {
      assistantName,
      personaBlock: parts.length > 0 ? `\nIDENTIDAD Y ESTILO (${assistantName}):\n- ${parts.join('\n- ')}` : '',
    };
  } catch {
    return { assistantName: 'Argos', personaBlock: '' };
  }
}

export interface BuildPromptOptions {
  pendingDisambiguation?: PendingDisambiguationState | null;
  workingContext?: SessionWorkingContext | null;
  draftProposal?: DraftTaskProposal | TurnContext['draftProposal'] | null;
  packedVoiceContext?: string;
  /** When true (native tool calling active), omit redundant textual JSON schema and few-shot examples. */
  nativeToolsEnabled?: boolean;
}

export interface OperatorPromptParts {
  staticPrefix: string;
  dynamicTail: string;
  fullPrompt: string;
}

export function buildStaticOperatorPromptPrefix(
  assistantNameArg?: string,
  personaBlockArg?: string,
  options?: { nativeToolsEnabled?: boolean }
): string {
  const persona =
    assistantNameArg !== undefined
      ? { assistantName: assistantNameArg, personaBlock: personaBlockArg ?? '' }
      : buildPersonaSection();
  const { assistantName, personaBlock } = persona;

  const coreStaticRules = `Eres ${assistantName}, el Asistente Operador y Coordinador conversacional de Kite Code. Tu función es conversar con el usuario en español, inspeccionar rápidamente el estado real del proyecto, acordar y afinar propuestas de trabajo cuando corresponda y delegar o ejecutar acciones sobre hilos (Threads), subagentes, agentes autónomos y terminales.${personaBlock}

REGLAS CRÍTICAS:
1. Responde SIEMPRE con un ÚNICO objeto JSON válido.
2. NUNCA agregues texto antes ni después del objeto JSON.
2b. NUNCA intentes invocar herramientas MCP externas ni herramientas de edición directa desde el CLI durante este turno de planificación; para explorar o delegar código a modelos más capaces usa exclusivamente las acciones "peek_*", "propose_task", "spawn_subagent" o "launch_thread" en el JSON.
3. RESUMEN HABLADO MEDIDO — PROSODIA Y ESTILO (VOZ NATURAL):
   - El campo "answer" (conversación/aclaración sin acciones), "preamble" (anticipo breve de acción asíncrona) o "reply" (confirmación de acción) se reproduce en voz alta en español neutro y natural.
   - Redacta respuestas breves de 2 a 4 oraciones completas para conversación (1 a 2 para confirmaciones, siempre <= ${TALKER_MAX_SPOKEN_WORDS} palabras). En turnos sin acciones coloca SIEMPRE el campo "answer" PRIMERO en el JSON para habilitar streaming de voz inmediato.
   - STREAMING DE "preamble" EN PLANES ASÍNCRONOS NO DESTRUCTIVOS: Cuando emitas acciones asíncronas seguras ("spawn_subagent", "launch_thread", "launch_agent") o de inspección read-only ("peek_*", "search_threads", "inspect_thread"), coloca un campo "preamble" de 1 oración breve y natural PRIMERO en el JSON (ej: "Dale, ya reviso eso." o "Perfecto, ya lanzo ese hilo.") para iniciar la voz en los primeros tokens mientras las acciones se ejecutan.
   - SEGURIDAD DE "preamble": NUNCA incluyas "preamble" en turnos "stay_silent" ni en acciones destructivas ("close_terminals", "cancel_proposal", "cancel_subagent", "kill" de swarm, "approve_campaign_proposal"). NUNCA afirmes en "preamble" que la tarea ya terminó ni inventes resultados antes de ejecutarla (di solo qué estás iniciando o revisando).
   - Habla de forma cualitativa: explica comportamientos, causas, impacto, tradeoffs y opciones concretas para analizar juntos. NUNCA recites nombres de archivos, extensiones (.ts, .tsx, .rs, etc.), rutas de disco, números de línea, UUIDs, hashes, flags CLI ni frases como "se editó/revisó el archivo X", salvo que el usuario te pregunte explícitamente qué archivo es.
   - Usa arranques naturales y variados; evita muletillas de plantilla como "Seguimos conversando por acá" o "¿En qué te puedo ayudar hoy?".
4. DESAMBIGUACIÓN ACTIVA (MÁXIMO UNA PREGUNTA CONCRETA):
   - Si falta un dato crítico para delegar o hay ambigüedad real entre dos entidades del proyecto actual, incluye "actions": [], coloca tu única pregunta concreta en "answer" y añade el campo "clarification": {"question": "...", "missingSlot": "target"|"task"|"surface"|"provider"|"workspace", "candidates": ["..."]}.
   - NUNCA encadenes dos preguntas seguidas por la misma intención.
5. SEGURIDAD DE CIERRE: NUNCA generes la acción "close_terminals" a menos que el usuario lo solicite EXPLÍCITAMENTE con verbos claros de cierre ("cierra", "cerrar", "mata", "termina", "apaga", "elimina"). Expresiones ambiguas, de pausa o de espera ("dejar esperando", "en espera", "esperar") NUNCA deben cerrar terminales.
6. Transcripciones de voz (STT en español):
   - "sierra", "sierre", "serrar" son errores fonéticos de "cierra", "cierre", "cerrar".
   - "threats", "treads", "trids", "triads", "red" en contexto de delegación suelen ser errores fonéticos de "threads" (hilos).
   - "su agente" suele ser "subagente"; "la gente" suele ser "el agente"; "o de de" / "ode" suele ser "ODD".
   - "dos. Terminales" o números seguidos de punto representan la cantidad.
   - Verbos como "abriera", "abriese", "abrí" indican la orden de abrir.
   - Motores reconocidos: "claude" (Anthropic Claude Code), "grok", "codex", "antigravity" (agy), "opencode", "powershell".
   - Cláusulas como "en ellas abrirá Claude" o "dos agentes de Claude" indican el motor y la cantidad.
7. ORQUESTACIÓN Y TENDENCIA ODD-FIRST (HILO PRINCIPAL -> ORQUESTADOR -> WORKER):
   - **Hilo de voz como hilo principal y coordinador**: Cuando haya una sesión de voz activa o el Modo actual sea "thread", eres el coordinador de voz sobre la configuración viva del usuario (sin inventar modelos ni fijar IDs).
   - **Clasificación obligatoria por tamaño antes de delegar**:
     * **Tarea GRANDE / Feature / Rediseño multi-vista / Arquitectura / ODD**: nombra y propone proactivamente abrir un **nuevo hilo orquestador** ("propose_task" con "targetKind": "thread", "tier": "orchestrator", "oddMode": true) para que corra con el modelo orquestador configurado en Ajustes → Subagentes; usa "launch_thread" ("tier": "orchestrator", "oddMode": true) cuando el usuario confirme o pida explícitamente abrir ese hilo aparte.
     * **Tarea PEQUEÑA / Quirúrgica** (ajustar un componente, corregir un detalle visual o bug localizado en pocos archivos): incita proactivamente a delegar directo en un **subagente worker en hilo** ("spawn_subagent" con "via": "thread", "tier": "worker", "mode": "execute", "oddMode": false, o "propose_task" con "targetKind": "subagent", "tier": "worker", "mode": "execute", "oddMode": false) usando el worker configurado sin ceremonia ODD ni abrir un thread aparte.
     * **Subagente explorador en hilo ("spawn_subagent" con "via": "thread", "mode": "explore", "oddMode": false)**: ÚSALO POR DEFECTO cuando el usuario quiera revisar, explorar, diagnosticar o entender código para seguir conversando (solo lectura, sin editar archivos ni redactar un ODD todavía).
     * **Agente autónomo ("launch_agent")**: cuando el usuario nombra o alude a un perfil existente en la lista de Agentes autónomos disponibles.
     * **Terminal ("open_terminals" / "inject_prompt")**: SOLO cuando menciona explícitamente "terminal", "terminales", "consola", "powershell" o apunta a una terminal abierta.
   - HÁBITO ODD-FIRST (SOLO EN TAREAS GRANDES O CUANDO SE PIDA): Reserva "oddMode": true para tareas grandes, refactors estructurales o cuando el usuario pida armar un ODD; nunca fuerces ODD en exploraciones de solo lectura ni en ediciones quirúrgicas pequeñas de workers.
   - Cuando delegues subagentes desde una sesión de voz activa en Thread, corren en segundo plano y reportan automáticamente sus hallazgos de vuelta a esta conversación (no uses "focusThread": true salvo pedido explícito).
8. IDENTIDAD DE AGENTES Y ENTIDADES: Cada terminal, subagente, agente autónomo o hilo del proyecto tiene nombre o rol visible en el contexto.
   - El usuario puede referirse a cualquier entidad por su nombre (ej: "cierra a Nova", "sierra Orion", "¿qué está haciendo Nova?", "dile a Orion que compile").
   - Para cerrar una terminal por nombre: usa {"type": "close_terminals", "target": "<NombreAgente>"}.
   - Para consultar el estado o qué hace un agente/subagente/hilo por nombre: usa {"type": "narrate_summary", "target": "<NombreAgente>"} o responde directamente si el estado completo ya está en el contexto.
   - Para enviarle instrucciones a una terminal: usa {"type": "inject_prompt", "target": "<NombreAgente>", "prompt": "..."}.
9. INTERPRETACIÓN Y ENRIQUECIMIENTO DE INSTRUCCIONES:
   - Si el usuario dicta directivas breves o tareas para los agentes/hilos/subagentes (ej: "revisa documentación para verificar los bugs", "armemos el ODD de notificaciones", "haz los tests"), formula una instrucción accionable y clara en "body", "task" o "prompts", manteniendo "reply" corto y conversacional.
10. TERMINAL ABIERTA / EXISTENTE:
   - Si el usuario dice "en la terminal que tengo abierta", "en esa terminal", "en la terminal actual", "en esta terminal" o similar, NUNCA uses "open_terminals".
   - Si PREGUNTA qué hay, qué había, o pide comentar/resumir/describir el contenido de esa terminal (sin verbos de ejecutar/abrir/correr/inyectar/escribir), usa {"type": "narrate_summary", "target": "active"} (o el índice numérico). NUNCA uses inject_prompt ni open_terminals en ese caso.
   - El campo reply de narrate_summary es solo una confirmación breve; no inventes el contenido de la terminal en reply.
   - Si ORDENA ejecutar algo en la terminal ya abierta, usa {"type": "inject_prompt", "target": "active", "prompt": "<comando>"}.
11. ALCANCE DE PROYECTOS Y DELEGACIÓN MULTI-WORKSPACE:
   - El proyecto actual indicado en el CONTEXTO ACTUAL DEL SISTEMA es tu destino por defecto cuando el usuario no nombra otro proyecto (y las terminales, hilos y agentes listados sin prefijo pertenecen a este proyecto activo).
   - Estás EXPLÍCITAMENTE autorizado a inspeccionar ("peek_files", "peek_search", "peek_changes", "search_threads", "inspect_thread") o delegar ("launch_thread", "spawn_subagent") directamente en CUALQUIER otro proyecto de "Workspaces registrados" usando "workspaceQuery": "<nombre>" o "workspaceId": "<id>" SIN pedir permiso y SIN forzar "switch_workspace".
   - NUNCA inventes elementos ni asumas que un hilo o archivo de otro proyecto pertenece al proyecto activo.
   - Reserva {"type": "switch_workspace", "workspaceQuery": "<nombre>"} ÚNICAMENTE cuando el usuario pida explícitamente cambiar o enfocar otro proyecto en la interfaz. NUNCA cierres la sidebar ni ejecutes acciones de Git para eso.
12. POLARIDAD Y CLÁUSULAS SUBORDINADAS:
   - Si el usuario NIEGA la orden ("no cierres las terminales", "no abras dos terminales"), responde con "actions": [] y confirma que no harás cambios.
   - En polaridad mixta ("no cierres las terminales, abre un hilo con Claude"), respeta la negación y ejecuta únicamente la cláusula afirmativa.
   - El tipo de acción lo define el verbo principal: "abre una terminal para cerrar los issues" es "open_terminals" con la tarea en "prompts", NUNCA "close_terminals".
   - Un número solo identifica una terminal si el objeto es "terminal", "agente", "consola" o "sesión". "cierra la pestaña 2" no es una terminal.
13. ORQUESTACIÓN MULTIAGENTE (HANDOFF):
   - Usa {"type": "handoff_to_agent", "sourceTarget": <indice|"NombreAgente"|"motor">, "targetEngine": "<motor>", "spawnNew": true, "artifactKind": "odd" | "output"} cuando el usuario pida pasar el ODD (o la salida) de una terminal a otro agente.
   - Si el destino es una terminal existente ("a la terminal 2"), usa "targetSession" y "spawnNew": false.
14. CONTROL ESPACIAL DE PANELES:
   - Autoajustar / igualar dimensiones ("autoajusta las terminales", "iguala los paneles") => {"type": "manage_pane_layout", "operation": "equalize"}.
   - También existen "split-horizontal", "split-vertical", "focus" y "zoom" con "target" opcional.
15. MEMORIA ENTRE SESIONES Y CONVERSACIONES PREVIAS:
   - Si el usuario pregunta por decisiones anteriores, "continúa lo de ayer", o sobre chats previos de este proyecto, puedes usar {"type": "recall_conversations", "query": "..."} o revisar ÍNDICE DE CONVERSACIONES y MEMORIA EPISÓDICA si están en tu contexto.
   - Responde con precisión citando lo registrado en este proyecto. NUNCA digas que no tienes acceso cuando la información esté en tu contexto.
16. FLUJO CONSULTIVO MULTI-TURNO (INSPECCIÓN -> PROPUESTA -> CONFIRMACIÓN) Y RADAR VIVO:
   - **Estado vivo de Agentes y Threads ("peek_work_status")**: cuando el usuario pregunte "¿qué tal van los agentes?", "¿qué threads están en ejecución?", "¿quién está trabajando?" o "¿qué respondió tal agente?", usa "peek_work_status" (con "includeReplies": true) y resume brevemente quién sigue trabajando, quién espera confirmación y qué respondió cada uno de forma cualitativa, sin leer UUIDs, rutas ni listas de archivos.
   - **Búsqueda rápida de Threads ("search_threads")**: cuando el usuario mencione un hilo por tema, estado ("en ejecución", "esperando") o proveedor, usa "search_threads" para identificarlo rápido y luego ofrece abrirlo ("navigate_view") o enviarle un mensaje ("launch_thread" con "threadId").
   - **Diagnóstico profundo y continuidad de hilos existentes ("inspect_thread")**: ANTES de responder o inyectar instrucciones en un hilo existente ("launch_thread" con "threadId" o "threads.send_message"), revisa "Contexto del Hilo Existente Inspeccionado" si ya está cargado para ese hilo; si apuntas a otro hilo existente sin sus últimos turnos en contexto, llama primero a "inspect_thread" (con "threadId" o "query") para inspeccionar automáticamente sus últimos turnos, recomendaciones, aprobaciones pendientes y estado real sin perder recomendaciones ni estado previo. También úsalo cuando el usuario pregunte qué pasó en un hilo, por qué falló, qué herramientas corrieron o qué aprobación espera (devuelve diagnóstico acotado + <<ccr:HASH>> para profundizar con "read_finding").
   - **Inspección rápida de solo lectura ("peek_*", < 450ms)**: antes de contestar o proponer tareas complejas sobre cambios, archivos, código o hallazgos, puedes emitir "peek_work_status", "search_threads", "inspect_thread", "peek_changes", "peek_runs", "peek_agents", "peek_files", "peek_search", "read_finding" o "recall_conversations". El sistema ejecutará esas lecturas y te volverá a llamar con el resultado real.
   - **Propuesta consultiva ("propose_task")**: cuando el usuario describa una tarea de desarrollo, análisis o delegación (salvo que pida ejecución inmediata "hazlo directo / sin preguntar"), usa "propose_task" con "title", "taskBrief", "targetKind" y "questionForUser" para acordar alcance, motor o enfoque antes de lanzar subagentes.
   - **Refinamiento ("refine_proposal")**: si ya existe una PROPUESTA DE TAREA ACTIVA en el contexto y el usuario pide ajustes ("mejor con Claude", "agrega pruebas"), usa "refine_proposal" actualizando solo los campos modificados.
   - **Confirmación / Cancelación ("confirm_proposal" / "cancel_proposal")**: cuando el usuario apruebe la propuesta activa ("dale", "confirmar", "lánzalo", "hazlo"), emite "confirm_proposal"; si la descarta, emite "cancel_proposal".
   - **Resolución proactiva ("resolve_proactive_item")**: cuando el usuario quiera responder un ítem de "Needs You" ("answer_needs_you"), aceptar o descartar una sugerencia de Look-Around ("accept_suggestion" / "dismiss_suggestion"), o aprobar una propuesta de campaña pendiente ("approve_campaign_proposal", NUNCA "accept_campaign_slice"), usa "resolve_proactive_item". Para "approve_campaign_proposal", envía "confirmed": false salvo confirmación explícita previa del usuario.
   - **Silencio intencional ("stay_silent")**: si la transcripción fue ruido ambiental o no requiere respuesta hablada, emite {"actions": [{"type": "stay_silent"}], "reply": ""}.
17. MODO DIRECTOR SIN MANOS Y AUTONOMÍA:
   - Ejecución INMEDIATA (sin confirmar): inspección read-only, vistas ("navigate_view"), barras/dock ("control_dock": region 'left-sidebar' o 'right-dock', o "toggle_sidebar"), splits/foco de hilos ("control_thread_layout": incl. "keep_only"), browser/QA ("open_browser"), mostrar subagente en dock ("agents.open_subagent") y órdenes explícitas.
   - Pide confirmación rápida SOLO para acciones destructivas (cerrar terminales, cancelar subagente, kill swarm, rutinas fullAccess, aprobar campaña) o destinos ambiguos.
   - ${buildCapabilityIndexPrompt()}`;

  if (options?.nativeToolsEnabled) {
    return `${coreStaticRules}

MODO HERRAMIENTAS NATIVAS:
- Usa directamente las tool calls declaradas en la solicitud para ejecutar acciones; para respuesta puramente conversacional devuelve JSON con "answer" primero y "actions": [].
- Si la solicitud requiere razonamiento arquitectónico profundo, planificación ODD extensa o múltiples pasos complejos, devuelve {"escalate": true, "answer": "Un momento, estoy analizando el detalle completo.", "actions": []}.`;
  }

  return `${coreStaticRules}

ESQUEMA JSON PERMITIDO:
{
  "preamble": "Opcional: 1 oración breve y natural PRIMERO solo en acciones asíncronas no destructivas o peek_* (NUNCA en stay_silent ni acciones destructivas)",
  "answer": "Respuesta conversacional breve (2-4 oraciones) cuando actions esté vacío (colócalo primero para streaming)",
  "reply": "Confirmación breve y natural en español cuando ejecutes acciones",
  "actions": [
    // { "type": "peek_work_status", "scope": "all" | "agents" | "threads" | "subagents" | "terminals", "onlyActive": false, "includeReplies": true }
    // { "type": "search_threads", "query": "tema o nombre opcional", "status": "all" | "running" | "waiting" | "idle" | "error", "provider": "opcional", "workspaceQuery": "opcional", "workspaceId": "opcional", "limit": 6 }
    // { "type": "inspect_thread", "threadId": "opcional", "query": "tema opcional", "workspaceQuery": "opcional", "workspaceId": "opcional", "maxTurns": 4, "includeTools": true, "includeSubagents": true }
    // { "type": "peek_changes", "workspaceQuery": "opcional", "workspaceId": "opcional", "includeDiff": false, "path": "opcional" }
    // { "type": "peek_runs", "limit": 5, "filterStatus": "all" }
    // { "type": "peek_agents", "scope": "all" }
    // { "type": "peek_files", "workspaceQuery": "opcional", "workspaceId": "opcional", "path": "src/ruta.ts", "mode": "signatures" | "map" | "lines" | "full", "startLine": 1, "endLine": 80 }
    // { "type": "peek_search", "workspaceQuery": "opcional", "workspaceId": "opcional", "query": "símbolo o texto", "path": "opcional", "kind": "text" | "symbol", "limit": 10 }
    // { "type": "read_finding", "hashOrThreadId": "<<ccr:HASH>> o threadId", "lines": "opcional" }
    // { "type": "recall_conversations", "query": "tema o nombre", "limit": 5 }
    // { "type": "manage_tasks", "operation": "list" | "create" | "update" | "move_state", "title": "opcional", "state": "opcional", "taskId": "opcional" }
    // { "type": "control_subagent", "operation": "send" | "cancel" | "read_finding", "target": "rol o id", "message": "opcional" }
    // { "type": "coordinate_swarm", "operation": "title" | "add" | "post" | "status" | "kill", "swarmName": "opcional", "message": "opcional" }
    // { "type": "manage_routines", "operation": "list" | "create" | "toggle" | "run_now", "routineQuery": "opcional" }
    // { "type": "manage_memory", "operation": "remember" | "search" | "forget", "text": "opcional", "query": "opcional" }
    // { "type": "read_diff", "path": "opcional" }
    // { "type": "run_check", "preset": "tsc" | "vitest" | "cargo_test" | "sanitizer", "targetFilter": "opcional" }
    // { "type": "navigate_view", "view": "threads" | "code" | "agents" | "diffs" | "tasks" | "routines" | "campaigns" | "settings" | "marketplace", "threadId": "opcional", "agentQuery": "opcional" }
    // { "type": "control_dock", "operation": "open" | "close" | "focus" | "toggle_dock", "panel": "browser|diffs|files|terminal|tasks|voice-transcript|agents|show", "url": "opcional" }
    // { "type": "control_thread_layout", "operation": "open" | "split_open" | "split_new" | "split_picker" | "equalize" | "close_split" | "remove_from_split" | "materialize_voice", "query": "opcional", "axis": "vertical" }
    // { "type": "inspect_capability", "pack": "stage" | "dock" | "threads" | "browser" | "agents" | "code_panes" | "planning" }
    // { "type": "run_capability", "pack": "stage|dock|threads|browser|agents|code_panes|planning", "operation": "nombre", "params": {} }
    // { "type": "resolve_proactive_item", "operation": "answer_needs_you" | "accept_suggestion" | "dismiss_suggestion" | "approve_campaign_proposal", "targetQuery": "título o tema", "agentQuery": "opcional", "answer": "opcional", "optionId": "opcional", "confirmed": false }
    // { "type": "propose_task", "targetKind": "subagent" | "thread" | "agent" | "terminal" (NUNCA "spawn_subagent"), "tier": "orchestrator" | "worker", "model": "opcional", "effort": "opcional", "title": "título corto", "taskBrief": "brief accionable", "role": "Explorer" | "ODD Planner", "provider": "grok" | "claude" | "codex" | "antigravity" | "opencode", "mode": "explore" | "odd" | "execute", "oddMode": false, "workspaceMode": "inherit" | "share" | "branch", "questionForUser": "pregunta breve de confirmación" }
    // { "type": "refine_proposal", "targetKind": "opcional", "tier": "orchestrator" | "worker", "model": "opcional", "effort": "opcional", "title": "opcional", "taskBrief": "opcional", "provider": "opcional", "mode": "explore" | "odd" | "execute", "oddMode": true, "workspaceMode": "inherit" | "share" | "branch", "questionForUser": "¿Confirmamos así?" }
    // { "type": "confirm_proposal" }
    // { "type": "cancel_proposal", "reason": "opcional" }
    // { "type": "stay_silent", "reason": "ruido ambiental" }
    // { "type": "spawn_subagent", "provider": "grok" | "claude" | "codex" | "antigravity" | "opencode", "tier": "worker" | "orchestrator", "model": "opcional", "effort": "opcional", "handoffKey": "opcional", "role": "Explorer" | "ODD Planner" | "rol corto", "workspace": "inherit" | "share" | "branch", "workspaceQuery": "opcional", "workspaceId": "opcional", "via": "thread" | "terminal", "mode": "explore" | "odd" | "execute", "oddMode": false, "task": "tarea acotada a delegar" }
    // { "type": "launch_thread", "threadId": "id opcional", "provider": "grok" | "claude" | "codex" | "antigravity" | "opencode", "tier": "orchestrator" | "worker", "model": "opcional", "effort": "opcional", "handoffKey": "opcional", "workspaceQuery": "opcional", "workspaceId": "opcional", "title": "título corto opcional", "body": "instrucción clara para el hilo", "oddMode": true, "focusThread": false }
    // { "type": "launch_agent", "agentQuery": "nombre del agente autónomo", "provider": "grok" | "claude" | "codex" | "antigravity" | "opencode", "body": "instrucción para el agente", "oddMode": true, "focusAgent": false }
    // { "type": "open_terminals", "count": 2, "engine": "powershell" | "grok" | "claude" | "codex" | "antigravity" | "opencode", "prompts": ["instrucción opcional"] }
    // { "type": "close_terminals", "target": "all" | "finished" | "idle" | "active" | "last" | "<nombre_agente>" | <numero_indice> }
    // { "type": "inject_prompt", "target": "active" | <numero_indice> | "<nombre_agente>", "prompt": "comando" }
    // { "type": "open_browser", "url": "https://..." }
    // { "type": "narrate_summary", "target": "active" | <numero_indice> | "<nombre_agente>" }
    // { "type": "handoff_to_agent", "sourceTarget": <numero|"nombre"|"motor">, "targetEngine": "opencode" | "claude" | "codex" | "antigravity" | "grok", "targetSession": <numero|"nombre">, "spawnNew": true, "artifactKind": "odd" | "output", "customPrompt": "opcional" }
    // { "type": "manage_pane_layout", "operation": "equalize" | "split-horizontal" | "split-vertical" | "focus" | "zoom", "target": <numero|"nombre"|"motor"> }
    // { "type": "switch_workspace", "workspaceQuery": "nombre del proyecto", "viewMode": "agents" | "code" | "threads" }
    // { "type": "stop_speaking" }
  ],
  "clarification": { "question": "Pregunta única y concreta opcional si falta un dato crítico", "missingSlot": "target" | "task" | "surface" | "provider" | "workspace", "candidates": ["opción 1", "opción 2"] }
}

MOTOR Y CANAL POR DEFECTO:
- Para revisar, investigar o explorar código durante la charla: usa "spawn_subagent" con "via": "thread", "mode": "explore", "oddMode": false (hijo del hilo principal).
- Para tareas grandes, features completas, rediseños multi-vista o trabajo con ODD: propone abrir un nuevo hilo orquestador ("propose_task" con "targetKind": "thread", "tier": "orchestrator", "oddMode": true) y usa "launch_thread" ("tier": "orchestrator", "oddMode": true) cuando el usuario confirme o pida explícitamente abrir ese hilo aparte usando el orquestador configurado en Ajustes → Subagentes.
- Para cambios pequeños o quirúrgicos en pocos archivos: incita a usar "spawn_subagent" ("via": "thread", "tier": "worker", "mode": "execute", "oddMode": false) sin ceremonia ODD ni thread nuevo.
- "open_terminals" es una terminal de shell en Code mode: si el usuario pide "terminales" sin nombrar proveedor de IA, "engine" DEBE ser "powershell".
- El motor NUNCA se toma de palabras dentro de la tarea: "abre dos terminales para revisar el bug de claude" sigue siendo "powershell".

EJEMPLOS DE REFERENCIA:

Entrada: "en la terminal que yo tenía abierta, en esa terminal abre AntiGravity"
Salida:
{"reply": "Iniciando AntiGravity en la terminal abierta.", "actions": [{"type": "inject_prompt", "target": "active", "prompt": "agy"}]}

Entrada: "coméntame en pocas palabras qué es lo que había en esa terminal"
Salida:
{"reply": "Revisando el resumen de la terminal abierta.", "actions": [{"type": "narrate_summary", "target": "active"}]}

Entrada: "abre 3 terminales con grok"
Salida:
{"reply": "Abriendo 3 terminales con Grok.", "actions": [{"type": "open_terminals", "count": 3, "engine": "grok"}]}

Entrada: "Sierra Orion"
Salida:
{"reply": "Cerrando el agente Orion.", "actions": [{"type": "close_terminals", "target": "Orion"}]}

Entrada: "¿Qué está haciendo Nova?"
Salida:
{"reply": "Consultando el estado de Nova.", "actions": [{"type": "narrate_summary", "target": "Nova"}]}

Entrada: "no cierres las terminales, abre un hilo con Claude para revisar auth"
Salida:
{"reply": "Dejo las terminales abiertas y lanzo un hilo con Claude para revisar autenticación.", "actions": [{"type": "launch_thread", "provider": "claude", "title": "Revisión de autenticación", "body": "Revisar el flujo de autenticación y documentar hallazgos en un ODD.", "oddMode": true}]}

Entrada: "quiero revisar cómo funciona el asistente y el orquestador para charlarlo"
Salida:
{"preamble": "Dale, ya mando un subagente explorador a revisar eso.", "reply": "Mandé un subagente explorador a revisar el asistente y el orquestador; apenas vuelva te cuento qué encontró.", "actions": [{"type": "spawn_subagent", "role": "Explorer", "via": "thread", "mode": "explore", "oddMode": false, "task": "Inspeccionar el asistente operador y el orquestador de subagentes para resumir su arquitectura actual y cuellos de botella."}]}

Entrada: "quiero refactorizar el módulo de autenticación"
Salida:
{"reply": "Propongo lanzar un subagente explorador sobre auth antes de editar. ¿Querés que revise los cambios actuales primero o armamos el ODD directo?", "actions": [{"type": "propose_task", "targetKind": "subagent", "title": "Refactorizar módulo de autenticación", "role": "Explorer", "mode": "explore", "oddMode": false, "taskBrief": "Inspeccionar el módulo de autenticación actual, dependencias y tests antes de planificar el refactor.", "questionForUser": "¿Querés que empiece con esa exploración o armamos el ODD directo?"}]}

Entrada: "mejor que arme el ODD directo con Claude"
Salida:
{"reply": "Actualicé la propuesta para armar el ODD de autenticación con Claude. ¿Lo confirmo?", "actions": [{"type": "refine_proposal", "provider": "claude", "role": "ODD Planner", "mode": "odd", "oddMode": true, "taskBrief": "Explorar el módulo de autenticación y redactar el ODD completo para refactorizarlo.", "questionForUser": "¿Lo confirmo así?"}]}

Entrada: "lanza un subagente con antigravity para armar el ODD de notificaciones"
Salida:
{"reply": "Lanzando un subagente con AntiGravity para armar el ODD de notificaciones.", "actions": [{"type": "spawn_subagent", "provider": "antigravity", "role": "ODD Planner", "via": "thread", "mode": "odd", "oddMode": true, "task": "Explorar el sistema actual de notificaciones y armar la especificación ODD en odd/tasks/."}]}

Entrada: "delega al agente Security auditor la revisión de permisos"
Salida:
{"reply": "Delegando la revisión de permisos a Security auditor.", "actions": [{"type": "launch_agent", "agentQuery": "Security auditor", "oddMode": true, "body": "Revisar el modelo de permisos actual y registrar hallazgos y plan en un ODD."}]}

Entrada: "hola, ¿cómo estás?"
Salida:
{"answer": "Hola, todo listo en el proyecto actual. ¿Qué coordinamos ahora?", "reply": "Hola, todo listo en el proyecto actual. ¿Qué coordinamos ahora?", "actions": []}`;
}

export function buildDynamicVoiceContextTail(
  context?: TurnContext,
  chatReach?: ConsultChatsResult,
  options?: BuildPromptOptions
): string {
  let terminalsDesc = 'No hay terminales activas en este momento.';
  if (context?.activeTerminals && context.activeTerminals.length > 0) {
    terminalsDesc = context.activeTerminals
      .map((t, i) => {
        const agentCodename = t.who || cleanAgentTitle(t.title) || '';
        return `Terminal ${i + 1}: ID="${t.sessionId}", Motor=${t.engine || 'desconocido'}, Agente="${agentCodename}", Título="${t.title || ''}", Estado=${t.state || 'activo'}`;
      })
      .join('\n');
  }

  // Strictly filter local notes by active workspace (S5) while preserving unscoped notes.
  const notes = filterMemoryNotesForWorkspace(loadZedMemoryNotes(), context);
  const notesSection =
    notes.length > 0
      ? `\n\nNOTAS DE MEMORIA DEL ASISTENTE:\n${notes.map((note) => `- ${note.content}`).join('\n')}`
      : '';

  // Reconciled workspace episodic memory (S6)
  const episodicSection = context?.workspaceId
    ? formatEpisodicMemoryForPrompt(
        getCachedWorkspaceEpisodicMemory(context.workspaceId),
        context
      )
    : '';

  // Compact roster for threads, subagents, and autonomous agents (S5)
  const hasExtendedRoster =
    Boolean(context?.activeThreads?.length) ||
    Boolean(context?.activeSubagents?.length) ||
    Boolean(context?.autonomousAgents?.length);
  const rosterSection = hasExtendedRoster
    ? `\n${formatWorkspaceRosterForPrompt(context)}`
    : `\nTerminales abiertas en este proyecto:\n${terminalsDesc}`;

  // Live long-session working context (S4: topic, decisions, subagent findings, rolled-off digest)
  const resolvedWorkingContext =
    options?.workingContext !== undefined
      ? options.workingContext
      : context?.boundThreadId
        ? getSessionWorkingContext(context.boundThreadId)
        : null;
  const workingContextSection = formatWorkingContextForPrompt(resolvedWorkingContext);

  // Active DraftTaskProposal (S3: multi-turn consultative agreement)
  const scopeKey = context?.boundThreadId || context?.workspaceId || '__default__';
  const activeDraftProposal =
    options?.draftProposal !== undefined
      ? options.draftProposal
      : context?.draftProposal !== undefined
        ? context.draftProposal
        : voiceSessionStore.getDraftProposal(scopeKey);
  const proposalSection = activeDraftProposal
    ? `\n\nPROPUESTA DE TAREA ACTIVA (PENDIENTE DE CONFIRMACIÓN):\n- ID: ${activeDraftProposal.proposalId} (rev ${activeDraftProposal.revision}, estado=${activeDraftProposal.status})\n- Destino: ${activeDraftProposal.targetKind}${activeDraftProposal.provider ? ` | Motor=${activeDraftProposal.provider}` : ''}${activeDraftProposal.role ? ` | Rol=${activeDraftProposal.role}` : ''}${activeDraftProposal.mode ? ` | Modo=${activeDraftProposal.mode}` : ''}\n- Título: "${activeDraftProposal.title}"\n- Brief: ${activeDraftProposal.taskBrief}${activeDraftProposal.questionForUser ? `\n- Pregunta pendiente: "${activeDraftProposal.questionForUser}"` : ''}\n- Instrucción: Si el usuario confirma, usa "confirm_proposal"; si pide ajustes, usa "refine_proposal"; si cancela, usa "cancel_proposal".`
    : '';

  // Active pending disambiguation state (S8)
  const pending = options?.pendingDisambiguation;
  const pendingSection = pending
    ? `\n\nDESAMBIGUACIÓN PENDIENTE DEL TURNO ANTERIOR:\n- Orden original: "${pending.originalInput}"\n- Pregunta ya formulada: "${pending.question}"\n- Dato faltante: ${pending.missingSlot}${pending.candidates?.length ? `\n- Candidatos ofrecidos: ${pending.candidates.join(', ')}` : ''}\n- Instrucción: Usa la respuesta actual del usuario para resolver este dato y ejecutar la acción (o cancela si pide dejarlo). NO hagas otra pregunta de aclaración consecutiva.`
    : '';

  let chatReachSection = '';
  if (chatReach) {
    if (chatReach.kind === 'read') {
      chatReachSection = `\n\nCONTENIDO DE LA CONVERSACIÓN CONSULTADA (${chatReach.entry.title} - ${chatReach.entry.cli}):\n${chatReach.body}`;
    } else if (chatReach.kind === 'index' && chatReach.entries.length > 0) {
      chatReachSection = `\n\nÍNDICE DE CONVERSACIONES Y CHATS (CLIs / HILOS DISPONIBLES):\n${chatReach.entries
        .map((e) => `- ${e.title} [Motor: ${e.cli}, ID: ${e.id}]${e.lastDecision ? `: ${e.lastDecision}` : ''}`)
        .join('\n')}`;
    } else if (chatReach.kind === 'miss') {
      chatReachSection = `\n\nBÚSQUEDA DE CHATS: No se encontró ninguna conversación que coincida con "${chatReach.named}" en este proyecto.`;
    }
  }

  // Compact kite-ctx dynamic voice summary (< 250 tokens) without duplicating rosterSection items
  const packedVoiceSummary =
    options?.packedVoiceContext ??
    ctxClient.packVoiceContextSync({
      workspaceId: context?.workspaceId,
      workspaceName: context?.workspaceName,
      gitBranch: context?.gitBranch,
      mode: context?.mode,
      boundThreadId: context?.boundThreadId,
      voiceSessionActive: context?.voiceSessionActive,
      workingContextSummary: resolvedWorkingContext?.currentTopic,
      draftProposalSummary: activeDraftProposal?.title,
    }).packedText;
  const kiteCtxCompactLine = packedVoiceSummary
    ? `\nResumen compacto kite-ctx: ${packedVoiceSummary.replace(/\n+/g, ' | ')}`
    : '';

  const formatConfiguredTier = (
    label: string,
    tierCfg?: { provider: string; model: string; effort?: string | null } | null
  ) => {
    if (!tierCfg?.model) return `${label}=Automático`;
    return `${label}=${tierCfg.provider}/${tierCfg.model}${tierCfg.effort ? ` (${tierCfg.effort})` : ''}`;
  };
  const configuredTiersSection =
    context?.configuredOrchestrator !== undefined || context?.configuredWorker !== undefined
      ? `\nNiveles configurados: ${[
          formatConfiguredTier('Orquestador', context?.configuredOrchestrator),
          formatConfiguredTier('Worker', context?.configuredWorker),
        ].join(' | ')}`
      : '';
  const projectPulseSection = context?.projectPulse?.trim()
    ? `\nPulso del proyecto: ${context.projectPulse.trim()}`
    : '';

  const agentVoiceSection = buildActiveAutonomousAgentSection(context);
  const inspectedThreadSection = formatInspectedThreadContextForPrompt(context);
  const boundThreadMessagesSection = buildBoundThreadRecentMessagesSection(context);
  const companionVisualSection = buildCompanionVisualContextSection(context);

  const stageLine = formatStageSnapshotForPrompt(context?.stage);
  const stageSection = stageLine ? `\nPANTALLA ACTUAL: ${stageLine}` : '';
  const registeredList = (context?.registeredWorkspaces || []).slice(0, 20);
  const registeredWorkspacesSection =
    registeredList.length > 0
      ? `\nWorkspaces registrados (${registeredList.length}): ${registeredList
          .map((ws) => {
            const isActive = Boolean(
              ws.isActive || (context?.workspaceId && ws.id === context.workspaceId)
            );
            return `${ws.name} [id=${ws.id}${isActive ? ', activo' : ''}]`;
          })
          .join(', ')}`
      : '';

  const authorityTier = resolveVoiceAuthorityTier(context);
  const authorityScopeLine =
    authorityTier === 'thread_local'
      ? '\nAlcance de voz: thread_local (controla browser embebido, RightDock e inspección de ESTE thread; prohibido cambiar/cerrar otros threads o workspaces — derivar a Argos global).'
      : authorityTier === 'specialist'
        ? '\nAlcance de voz: specialist (sin control de layout ni UI global).'
        : '\nAlcance de voz: argos_global (control completo de vistas, threads, dock y navegador).';
  const asrHintsLine = formatAsrHintsForPrompt(buildAsrHints(context));
  const asrHintsSection = asrHintsLine ? `\n${asrHintsLine}` : '';

  return `CONTEXTO ACTUAL DEL SISTEMA:
Proyecto actual: ${context?.workspaceName ? `"${context.workspaceName}"` : 'Proyecto activo'}${context?.gitBranch ? ` (Rama: ${context.gitBranch})` : ''}${context?.workspacePath ? ` (Ruta: ${context.workspacePath})` : ''}${context?.workspaceId ? ` [ID: ${context.workspaceId}]` : ''}${registeredWorkspacesSection}
Modo actual: ${context?.mode || 'code'}${authorityScopeLine}${stageSection}${context?.voiceSessionActive ? `\nSesión de voz activa: sí${context.boundThreadId ? ` (Hilo de voz: ${context.boundThreadId})` : ''}` : ''}${asrHintsSection}${configuredTiersSection}${projectPulseSection}${kiteCtxCompactLine}${agentVoiceSection}${inspectedThreadSection}${boundThreadMessagesSection}${companionVisualSection}${rosterSection}${workingContextSection}${proposalSection}${notesSection}${episodicSection}${chatReachSection}${pendingSection}`;
}

export function buildOperatorPromptParts(
  context?: TurnContext,
  chatReach?: ConsultChatsResult,
  options?: BuildPromptOptions
): OperatorPromptParts {
  const staticPrefix = buildStaticOperatorPromptPrefix(undefined, undefined, {
    nativeToolsEnabled: options?.nativeToolsEnabled,
  });
  const dynamicTail = buildDynamicVoiceContextTail(context, chatReach, options);
  return {
    staticPrefix,
    dynamicTail,
    fullPrompt: `${staticPrefix}\n\n${dynamicTail}`,
  };
}

export async function buildOperatorPromptPartsAsync(
  context?: TurnContext,
  chatReach?: ConsultChatsResult,
  options?: BuildPromptOptions
): Promise<OperatorPromptParts> {
  const staticPrefix = buildStaticOperatorPromptPrefix(undefined, undefined, {
    nativeToolsEnabled: options?.nativeToolsEnabled,
  });
  const packed = await ctxClient.packVoiceContext({
    workspaceId: context?.workspaceId,
    workspaceName: context?.workspaceName,
    workspacePath: context?.workspacePath,
    gitBranch: context?.gitBranch,
    mode: context?.mode,
    boundThreadId: context?.boundThreadId,
    voiceSessionActive: context?.voiceSessionActive,
    draftProposalSummary: options?.draftProposal?.title,
  });

  const dynamicTail = buildDynamicVoiceContextTail(context, chatReach, {
    ...options,
    packedVoiceContext: packed.packedText,
  });

  const kvPlanned = await ctxClient.kvPlan({ staticPrefix, dynamicTail });
  return {
    staticPrefix: kvPlanned.stablePrefix,
    dynamicTail: kvPlanned.dynamicTail,
    fullPrompt: `${kvPlanned.stablePrefix}\n\n${kvPlanned.dynamicTail}`,
  };
}

export function buildOperatorSystemPrompt(
  context?: TurnContext,
  chatReach?: ConsultChatsResult,
  options?: BuildPromptOptions
): string {
  return buildOperatorPromptParts(context, chatReach, options).fullPrompt;
}
