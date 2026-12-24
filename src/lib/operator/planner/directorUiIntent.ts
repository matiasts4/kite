// Kite Code — Deterministic L0 Director UI Intent Router (S2, S3)
// Confidence-gated, Spanish-first (neutral + Rioplatense/voseo + English) matcher for
// fast reversible Argos UI actions: view navigation, overlay exit, sidebar/dock control,
// thread focusing & split layout, embedded browser control, and bounded 2-clause UI chains.

import type { LiveStageSnapshot } from '../context/stageSnapshot';
import type {
  ControlDockAction,
  ControlThreadLayoutAction,
  NavigateViewAction,
  OperatorContractAction,
  WorkspaceAutonomousAgentSnapshot,
  WorkspaceThreadSnapshot,
} from '../contract';

type OpenBrowserAction = Extract<OperatorContractAction, { type: 'open_browser' }>;
import { analyzeClausePolarity } from './clausePolarity';
import { normalizeSpanishVoiceStt } from './voiceNormalizer';

export type FastUiIntentTier = 'tier_a_zero_ipc' | 'tier_b_cached_lookup';

export type FastUiRejectReason =
  | 'empty'
  | 'veto_director_unauthorized'
  | 'veto_negated'
  | 'veto_interrogative'
  | 'veto_delegation_or_analysis'
  | 'veto_length'
  | 'veto_compound_contaminated'
  | 'ambiguous_thread'
  | 'no_match';

export interface DirectorUiIntentMatch {
  intentId: string;
  tier: FastUiIntentTier;
  actions: OperatorContractAction[];
  reply: string;
  /** True when all matched actions are strictly idempotent (safe for deduped execution). */
  idempotent: boolean;
  /** True when the matched action requires bounded Tier-B thread lookup during execution. */
  requiresThreadLookup?: boolean;
}

export interface DirectorUiIntentParseResult {
  match: DirectorUiIntentMatch | null;
  rejectReason?: FastUiRejectReason;
}

export interface DirectorUiIntentOptions {
  stage?: LiveStageSnapshot | null;
  directorAuthorized?: boolean;
  activeThreads?: WorkspaceThreadSnapshot[];
  autonomousAgents?: WorkspaceAutonomousAgentSnapshot[];
}

const MAX_SINGLE_CLAUSE_WORDS = 16;
const MAX_SINGLE_CLAUSE_CHARS = 110;
const MAX_COMPOUND_WORDS = 22;
const MAX_COMPOUND_CHARS = 150;

const INTERROGATIVE_VETO_RE =
  /(?:^[¿]|[\?]$|(?:^|\s)(?:qu[eé]|cu[aá]l(?:es)?|cu[aá]nt[oa]s?|d[oó]nde|c[oó]mo|por\s+qu[eé]|qui[eé]n(?:es)?)(?![a-záéíóúñ])|(?<![a-záéíóúñ])(?:dime|decime|cu[eé]ntame|contame|expl[ií]came|explica|com[eé]ntame|d[aá]me\s+un\s+resumen|what(?:'s|\s+is)|which|where|how|why|tell\s+me)(?![a-záéíóúñ]))/i;

const DELEGATION_OR_ANALYSIS_VETO_RE =
  /\b(?:revisa(?:r)?|inspecciona(?:r)?|analiza(?:r)?|investiga(?:r)?|audita(?:r)?|testea(?:r|s)?|prueba(?:r|s)?|probar|arregla(?:r)?|corrige|corregir|fix(?:ea(?:r)?)?|implementa(?:r)?|construye|construir|crea(?:r)?\s+(?:un[ao]?\s+)?(?:tarea|rutina|odd|plan|hilo|thread|subagente|agente)|lanza(?:r)?\s+(?:un[ao]?\s+)?(?:subagente|agente|swarm|hilo|thread|tests?|pruebas?)|delega(?:r)?|env[ií]a(?:r)?|manda(?:r)?|dile|p[ií]dele|escribe|escribir|inyecta(?:r)?|ejecuta(?:r)?|corre(?:r)?\s+(?:los\s+)?(?:tests?|checks?|vitest|cargo|tsc)|compara(?:r)?|resum(?:e|en|ir)|narr[aá](?:r|me)?|busca(?:r)?\s+(?:en\s+)?(?:el\s+c[oó]digo|archivos?|errores?)|para\s+(?:arreglar|revisar|investigar|testear|probar|ver\s+por\s+qu[eé]|implementar|crear|hacer|buscar|analizar|compilar))\b/i;

const CODE_FILE_EXTENSION_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|toml|json|md|css|scss|html|yml|yaml|sql|sh|ps1|py|go|java|kt|swift|c|cpp|h|hpp|txt|lock|env|svg|png|jpg|jpeg|webp)$/i;

const NAV_VERB_SOURCE =
  've\\s+a(?:l)?|ir\\s+a(?:l)?|vete\\s+a(?:l)?|cambia(?:te|r)?\\s+(?:a(?:l)?|hacia)|c[aá]mbiate\\s+(?:a(?:l)?|hacia)|pasa(?:te|r)?\\s+(?:a(?:l)?|hacia)|p[aá]same\\s+(?:a(?:l)?|hacia)|mu[eé]strame|mostr[aá]me|muestra|mostrar|ense[ñn]ame|ll[eé]vame\\s+(?:a(?:l)?|hacia)|abre|abrir|abr[ií]|abrime|[aá]breme|pon(?:me)?|vuelve\\s+a(?:l)?|regresa\\s+a(?:l)?|navega(?:r)?\\s+(?:a(?:l)?|hacia)|go\\s+to|switch\\s+to|open|show';

const SHOW_VERB_SOURCE =
  'abre|abrir|abr[ií]|abrime|[aá]breme|muestra|mostrar|mu[eé]strame|mostr[aá]me|ense[ñn]ame|despliega|desplegar|desplieg[aá]|expande|expandir|maximiza|maximizar|pon(?:me)?|open|show|expand';

const HIDE_VERB_SOURCE =
  'oculta|ocultar|ocult[aá]|esconde|esconder|minimiza|minimizar|minimiz[aá]|cierra|cerrar|cerr[aá]|ci[eé]rrame|colapsa|colapsar|plega|pliega|repliega|quita|quitar|hide|collapse|close|minimize';

const TOGGLE_VERB_SOURCE =
  'alterna|alternar|altern[aá]|toggle|cambia\\s+la\\s+visibilidad\\s+de(?:l)?';

const FOCUS_VERB_SOURCE =
  'enfoca|enfocar|enf[oó]came|enf[oó]cate|focaliza|focalizar|haz(?:le)?\\s+foco\\s+(?:en|a(?:l)?)|pon(?:er|le)?\\s+(?:el\\s+)?foco\\s+(?:en|a(?:l)?)|focus(?:\\s+on)?';

const LEFT_SIDEBAR_NOUN =
  '(?:barra\\s+lateral(?:\\s+izquierda)?|barra\\s+izquierda|sidebar(?:\\s+izquierd[ao])?|panel\\s+izquierdo|men[uú]\\s+lateral(?:\\s+izquierdo)?|left\\s+sidebar)';

const RIGHT_DOCK_NOUN =
  '(?:right\\s*dock|dock(?:\\s+derecho)?|panel\\s+lateral\\s+derecho|panel\\s+derecho|barra\\s+lateral\\s+derecha|barra\\s+derecha)';

const BOTTOM_DRAWER_NOUN =
  '(?:bottom\\s*drawer|drawer(?:\\s+inferior)?|panel\\s+inferior|bandeja\\s+inferior)';

const COMPOUND_SPLIT_RE = /\s+(?:y\s+(?:luego|despu[eé]s)|y|luego|despu[eé]s)\s+/i;

function foldText(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTrailingPunct(text: string): string {
  return text.replace(/[\s.,;:!]+$/, '').trim();
}

function stripLeadingCourtesy(text: string): string {
  return text
    .replace(/^(?:por\s+favor\s+|ahora\s+|ok(?:ay|ey)?\s+|bueno\s+|dale\s+|che\s+|oye\s+|mira\s+)+/i, '')
    .replace(/\s+(?:por\s+favor|ahora|ya)$/i, '')
    .trim();
}

function countWords(text: string): number {
  const clean = text.trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

function checkHardVetoes(
  rawClause: string,
  maxWords: number,
  maxChars: number
): FastUiRejectReason | null {
  const trimmed = rawClause.trim();
  if (!trimmed) return 'empty';
  if (countWords(trimmed) > maxWords || trimmed.length > maxChars) {
    return 'veto_length';
  }
  if (INTERROGATIVE_VETO_RE.test(trimmed)) {
    return 'veto_interrogative';
  }
  if (DELEGATION_OR_ANALYSIS_VETO_RE.test(trimmed)) {
    return 'veto_delegation_or_analysis';
  }
  return null;
}

function resolveStageOpenEntries(
  stage?: LiveStageSnapshot | null,
  activeThreads?: WorkspaceThreadSnapshot[]
): Array<{ id: string; title: string }> {
  const openIds = stage?.openThreadIds?.filter(Boolean) || [];
  if (openIds.length === 0) return [];
  const titleById = new Map<string, string>();
  for (const entry of stage?.openThreads || []) {
    if (entry.id && entry.title) {
      titleById.set(entry.id, entry.title);
    }
  }
  for (const th of activeThreads || []) {
    if (th.id && th.title && !titleById.has(th.id)) {
      titleById.set(th.id, th.title);
    }
  }
  if (stage?.selectedThreadId && stage.selectedThreadTitle && !titleById.has(stage.selectedThreadId)) {
    titleById.set(stage.selectedThreadId, stage.selectedThreadTitle);
  }
  return openIds.map((id) => ({ id, title: titleById.get(id) || id }));
}

function resolveOrdinalIndex(raw: string, length: number): number | null {
  if (length <= 0) return null;
  const f = foldText(raw);
  if (/^(?:primer[oa]?|1|uno|izquierd[ao])$/.test(f)) return 0;
  if (/^(?:segund[oa]|2|dos)$/.test(f)) return length >= 2 ? 1 : null;
  if (/^(?:tercer[oa]?|3|tres)$/.test(f)) return length >= 3 ? 2 : null;
  if (/^(?:cuart[oa]|4|cuatro)$/.test(f)) return length >= 4 ? 3 : null;
  if (/^(?:derech[ao]|ultim[oa])$/.test(f)) return length - 1;
  return null;
}

function matchWarmThread(
  rawQuery: string,
  stage?: LiveStageSnapshot | null,
  activeThreads?: WorkspaceThreadSnapshot[],
  openOnly = false
): { threadId?: string; title?: string; ambiguous?: boolean } {
  const qFold = foldText(rawQuery);
  if (!qFold || qFold.length < 2) return {};

  const openEntries = resolveStageOpenEntries(stage, activeThreads);
  const candidates: Array<{ id: string; title: string }> = openOnly
    ? openEntries
    : [
        ...openEntries,
        ...(activeThreads || [])
          .filter((th) => !openEntries.some((o) => o.id === th.id))
          .map((th) => ({ id: th.id, title: th.title })),
      ];

  if (candidates.length === 0) return {};

  const exact = candidates.find(
    (c) => foldText(c.id) === qFold || foldText(c.title) === qFold
  );
  if (exact) return { threadId: exact.id, title: exact.title };

  const tokens = qFold.split(' ').filter((t) => t.length >= 2);
  const scored: Array<{ id: string; title: string; score: number }> = [];
  for (const c of candidates) {
    const tFold = foldText(c.title);
    if (tFold.includes(qFold)) {
      scored.push({ id: c.id, title: c.title, score: 100 - Math.min(30, tFold.length - qFold.length) });
      continue;
    }
    if (tokens.length > 0 && tokens.every((tok) => tFold.includes(tok))) {
      scored.push({ id: c.id, title: c.title, score: 80 });
    }
  }

  if (scored.length === 1) {
    return { threadId: scored[0].id, title: scored[0].title };
  }
  if (scored.length > 1) {
    scored.sort((a, b) => b.score - a.score);
    if (scored[0].score >= scored[1].score + 20) {
      return { threadId: scored[0].id, title: scored[0].title };
    }
    return { ambiguous: true };
  }
  return {};
}

function matchMaterializeVoice(clause: string): DirectorUiIntentMatch | null {
  const matRe =
    /(?:(?:pasa|pas[aá]|convierte|guarda|mu[eé]strame|mostr[aá]me|lleva|abre|abr[ií])\s+(?:toda\s+)?(?:esta\s+)?(?:conversaci[oó]n|charla|llamada|sesi[oó]n(?:\s+de\s+voz)?)\s+(?:a(?:l)?|en(?:\s+el)?)\s+(?:(?:un|el|la)\s+)?(?:nuevo\s+)?(?:hilo|thread|split|panel\s+dividido|dock|transcripci[oó]n)|materializa(?:r)?\s+(?:esta\s+)?(?:conversaci[oó]n|charla|llamada|sesi[oó]n))/i;
  if (!matRe.test(clause)) return null;

  const lower = foldText(clause);
  const target: 'thread' | 'split' | 'dock' =
    /\b(?:split|dividid[oa]|al\s+lado)\b/.test(lower)
      ? 'split'
      : /\b(?:dock|transcripcion)\b/.test(lower)
        ? 'dock'
        : 'thread';

  const action: ControlThreadLayoutAction = {
    type: 'control_thread_layout',
    operation: 'materialize_voice',
    target,
  };
  return {
    intentId: 'director.thread_materialize_voice',
    tier: 'tier_a_zero_ipc',
    actions: [action],
    reply:
      target === 'dock'
        ? 'Abriendo la transcripción de esta conversación en el dock.'
        : 'Pasando esta conversación a un hilo.',
    idempotent: false,
  };
}

function matchCloseOverlay(
  clause: string,
  stage?: LiveStageSnapshot | null
): DirectorUiIntentMatch | null {
  const explicitOverlayRe = new RegExp(
    `^(?:${HIDE_VERB_SOURCE}|sal(?:ir)?\\s+de)\\s+(?:(?:el|la|los|las)\\s+)?(?:ajustes|configuraci[oó]n|settings|preferencias|rutinas|routines|campa[ñn]as|campaigns|marketplace|tienda|overlay)$`,
    'i'
  );
  const genericBackRe = /^(?:vuelve\s+atr[aá]s|regresa(?:\s+a\s+la\s+vista\s+principal)?|cierra\s+el\s+overlay)$/i;

  const isExplicit = explicitOverlayRe.test(clause);
  const isGenericWithOverlay =
    genericBackRe.test(clause) && Boolean(stage?.activeOverlay && stage.activeOverlay !== 'none');

  if (!isExplicit && !isGenericWithOverlay) return null;

  const fallbackView: NavigateViewAction['view'] =
    stage?.workMode === 'agent' ? 'agents' : stage?.workMode === 'code' ? 'code' : 'threads';

  return {
    intentId: 'director.close_overlay',
    tier: 'tier_a_zero_ipc',
    actions: [{ type: 'navigate_view', view: fallbackView }],
    reply: `Volviendo a ${fallbackView === 'code' ? 'Code' : fallbackView === 'agents' ? 'Agents' : 'Threads'}.`,
    idempotent: true,
  };
}

function matchBrowserAction(clause: string): DirectorUiIntentMatch | null {
  // 1. Close embedded browser (strictly anchored — never matches "cierra sesión de gmail en el navegador")
  const closeBrowserRe = new RegExp(
    `^(?:${HIDE_VERB_SOURCE})\\s+(?:(?:el|la\\s+pesta[ñn]a\\s+del?)\\s+)?(?:navegador|browser)(?:\\s+(?:embebido|interno|del\\s+dock))?$`,
    'i'
  );
  if (closeBrowserRe.test(clause)) {
    const action: ControlDockAction = {
      type: 'control_dock',
      operation: 'close',
      panel: 'browser',
      region: 'right-dock',
    };
    return {
      intentId: 'director.browser_close',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: 'Cerrando el navegador embebido.',
      idempotent: true,
    };
  }

  // 2. Open browser (URL, localhost, bare port, domain, or bare "abre el browser/navegador")
  const openHeadRe = new RegExp(`^(?:${NAV_VERB_SOURCE}|${SHOW_VERB_SOURCE})\\s+(.+)$`, 'i');
  const headMatch = clause.match(openHeadRe);
  if (!headMatch) return null;
  const rest = headMatch[1].trim();

  const isExternal = /\b(?:navegador\s+externo|browser\s+externo|externo|external)\b/i.test(rest);
  const cleanedRest = rest
    .replace(/\b(?:en\s+el\s+)?(?:navegador|browser)\s+externo\b/gi, '')
    .replace(/\b(?:en\s+el\s+)?(?:navegador|browser)(?:\s+(?:embebido|interno|web))?\b/gi, '')
    .replace(/\b(?:en\s+el\s+)?(?:right\s*dock|dock)\b/gi, '')
    .trim();

  const mentionsBrowserWord = /\b(?:navegador|browser)\b/i.test(rest);

  // Full URL: https://... or http://...
  const httpMatch = rest.match(/(https?:\/\/[^\s]+)/i);
  if (httpMatch) {
    const url = stripTrailingPunct(httpMatch[1]);
    const action: OpenBrowserAction = {
      type: 'open_browser',
      url,
      ...(isExternal ? { external: true } : {}),
    };
    return {
      intentId: 'director.browser_open',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: `Abriendo ${url}.`,
      idempotent: true,
    };
  }

  // Localhost / 127.0.0.1 with optional port & path
  const localMatch = rest.match(
    /\b((?:localhost|127\.0\.0\.1)(?::\d{2,5})?(?:\/[^\s]*)?)/i
  );
  if (localMatch) {
    let rawLocal = stripTrailingPunct(localMatch[1]);
    // Also support "localhost 5173" (spoken without colon)
    if (!rawLocal.includes(':')) {
      const spacePort = rest.match(/\b(?:localhost|127\.0\.0\.1)\s+(\d{2,5})\b/i);
      if (spacePort) {
        rawLocal = `${rawLocal}:${spacePort[1]}`;
      }
    }
    const url = /^https?:\/\//i.test(rawLocal) ? rawLocal : `http://${rawLocal}`;
    const action: OpenBrowserAction = {
      type: 'open_browser',
      url,
      ...(isExternal ? { external: true } : {}),
    };
    return {
      intentId: 'director.browser_open',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: `Abriendo ${url}.`,
      idempotent: true,
    };
  }

  // Bare port: "abre el puerto 5173 [en el browser]" or "abre el browser en 5173"
  const portMatch =
    rest.match(/\b(?:el\s+)?(?:puerto|port)\s+(\d{2,5})\b/i) ||
    (mentionsBrowserWord ? rest.match(/\b(?:en\s+(?:el\s+)?)?(\d{4,5})\b/i) : null);
  if (portMatch) {
    const url = `http://localhost:${portMatch[1]}`;
    const action: OpenBrowserAction = {
      type: 'open_browser',
      url,
      ...(isExternal ? { external: true } : {}),
    };
    return {
      intentId: 'director.browser_open',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: `Abriendo ${url}.`,
      idempotent: true,
    };
  }

  // Domain with TLD (reject source code file extensions like App.tsx unless browser is explicitly named)
  const domainMatch = cleanedRest.match(
    /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z]{2,10})+(?:\/[^\s]*)?)\b/i
  );
  if (domainMatch && (mentionsBrowserWord || !CODE_FILE_EXTENSION_RE.test(domainMatch[1]))) {
    const url = stripTrailingPunct(domainMatch[1]);
    const action: OpenBrowserAction = {
      type: 'open_browser',
      url,
      ...(isExternal ? { external: true } : {}),
    };
    return {
      intentId: 'director.browser_open',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: `Abriendo ${url}.`,
      idempotent: true,
    };
  }

  // Bare "abre el navegador" / "abre el browser" / "abre el navegador web"
  if (mentionsBrowserWord && /^(?:(?:el|la\s+pesta[ñn]a\s+del?)\s+)?(?:navegador|browser)(?:\s+(?:web|embebido|interno))?$/i.test(rest)) {
    const action: OpenBrowserAction = {
      type: 'open_browser',
      url: 'https://google.com',
      ...(isExternal ? { external: true } : {}),
    };
    return {
      intentId: 'director.browser_open',
      tier: 'tier_a_zero_ipc',
      actions: [action],
      reply: 'Abriendo navegador en https://google.com.',
      idempotent: true,
    };
  }

  return null;
}

const DOCK_PANEL_ALIASES: Array<{
  panel: string;
  pattern: RegExp;
  /** 'none' = always dock panel; 'non_open' = open needs panel/dock cue, close/focus allowed; 'strict' = ALWAYS requires explicit panel/tab/dock cue (e.g. terminal/agents). */
  cueLevel: 'none' | 'non_open' | 'strict';
  labelEs: string;
}> = [
  {
    panel: 'voice-transcript',
    pattern: /^(?:transcripci[oó]n(?:\s+de\s+voz)?|transcript|voice[- ]?transcript)$/i,
    cueLevel: 'none',
    labelEs: 'transcripción',
  },
  {
    panel: 'files',
    pattern: /^(?:archivos|files|explorador(?:\s+de\s+archivos)?)$/i,
    cueLevel: 'none',
    labelEs: 'archivos',
  },
  {
    panel: 'prompts',
    pattern: /^prompts?$/i,
    cueLevel: 'none',
    labelEs: 'prompts',
  },
  {
    panel: 'quotas',
    pattern: /^(?:cuotas?|quotas?)$/i,
    cueLevel: 'none',
    labelEs: 'cuotas',
  },
  {
    panel: 'skills',
    pattern: /^(?:skills?|habilidades?)$/i,
    cueLevel: 'none',
    labelEs: 'skills',
  },
  {
    panel: 'odd-tracker',
    pattern: /^(?:odd[- ]?tracker|seguimiento\s+de\s+odds?)$/i,
    cueLevel: 'none',
    labelEs: 'ODD Tracker',
  },
  {
    panel: 'project-roadmap',
    pattern: /^(?:roadmap|project[- ]?roadmap|hoja\s+de\s+ruta)$/i,
    cueLevel: 'none',
    labelEs: 'roadmap',
  },
  {
    panel: 'diffs',
    pattern: /^(?:diffs?|cambios(?:\s+git)?)$/i,
    cueLevel: 'non_open',
    labelEs: 'diffs',
  },
  {
    panel: 'tasks',
    pattern: /^(?:tareas|tasks)$/i,
    cueLevel: 'non_open',
    labelEs: 'tareas',
  },
  {
    panel: 'agents',
    pattern: /^(?:agentes|subagentes|agents)$/i,
    cueLevel: 'strict',
    labelEs: 'agentes',
  },
  {
    panel: 'terminal',
    pattern: /^terminal(?:es)?$/i,
    cueLevel: 'strict',
    labelEs: 'terminal',
  },
  {
    panel: 'browser',
    pattern: /^(?:browser|navegador)$/i,
    cueLevel: 'strict',
    labelEs: 'browser',
  },
  {
    panel: 'show',
    pattern: /^show$/i,
    cueLevel: 'strict',
    labelEs: 'Show',
  },
];

function matchDockOrSidebar(clause: string): DirectorUiIntentMatch | null {
  // 1. Container toggles (left-sidebar, right-dock, bottom-drawer)
  const containerSpecs: Array<{
    region: 'left-sidebar' | 'right-dock' | 'bottom-drawer';
    noun: string;
    labelEs: string;
  }> = [
    { region: 'left-sidebar', noun: LEFT_SIDEBAR_NOUN, labelEs: 'la barra lateral izquierda' },
    { region: 'bottom-drawer', noun: BOTTOM_DRAWER_NOUN, labelEs: 'el panel inferior' },
    { region: 'right-dock', noun: RIGHT_DOCK_NOUN, labelEs: 'el panel lateral derecho' },
  ];

  for (const spec of containerSpecs) {
    const showRe = new RegExp(`^(?:${SHOW_VERB_SOURCE})\\s+(?:(?:el|la)\\s+)?${spec.noun}$`, 'i');
    if (showRe.test(clause)) {
      const action: ControlDockAction = {
        type: 'control_dock',
        operation: 'toggle_dock',
        region: spec.region,
        visible: true,
      };
      return {
        intentId: `director.dock_show_${spec.region}`,
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `Mostrando ${spec.labelEs}.`,
        idempotent: true,
      };
    }

    const hideRe = new RegExp(`^(?:${HIDE_VERB_SOURCE})\\s+(?:(?:el|la)\\s+)?${spec.noun}$`, 'i');
    if (hideRe.test(clause)) {
      const action: ControlDockAction = {
        type: 'control_dock',
        operation: 'toggle_dock',
        region: spec.region,
        visible: false,
      };
      return {
        intentId: `director.dock_hide_${spec.region}`,
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `Ocultando ${spec.labelEs}.`,
        idempotent: true,
      };
    }

    const toggleRe = new RegExp(`^(?:${TOGGLE_VERB_SOURCE})\\s+(?:(?:el|la)\\s+)?${spec.noun}$`, 'i');
    if (toggleRe.test(clause)) {
      const action: ControlDockAction = {
        type: 'control_dock',
        operation: 'toggle_dock',
        region: spec.region,
      };
      return {
        intentId: `director.dock_toggle_${spec.region}`,
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `Alternando ${spec.labelEs}.`,
        idempotent: false,
      };
    }
  }

  // 2. Specific built-in dock panel (open / close / focus)
  const panelOpMatch =
    clause.match(new RegExp(`^(${SHOW_VERB_SOURCE})\\s+(.+)$`, 'i')) ||
    clause.match(new RegExp(`^(${HIDE_VERB_SOURCE})\\s+(.+)$`, 'i')) ||
    clause.match(new RegExp(`^(${FOCUS_VERB_SOURCE})\\s+(.+)$`, 'i'));

  if (!panelOpMatch) return null;

  const verb = panelOpMatch[1];
  const rawRest = panelOpMatch[2].trim();
  const isShow = new RegExp(`^(?:${SHOW_VERB_SOURCE})$`, 'i').test(verb);
  const isHide = new RegExp(`^(?:${HIDE_VERB_SOURCE})$`, 'i').test(verb);
  const operation: 'open' | 'close' | 'focus' = isHide ? 'close' : isShow ? 'open' : 'focus';

  const hasBottomCue = /\b(?:bottom\s*drawer|drawer\s+inferior|panel\s+inferior)\b/i.test(rawRest);
  const hasDockSuffix = /\b(?:en\s+el\s+)?(?:right\s*dock|dock|bottom\s*drawer|drawer\s+inferior)\b/i.test(rawRest);
  const hasPanelPrefix = /^(?:(?:el|la)\s+)?(?:panel|pesta[ñn]a|tab)\s+(?:de\s+)?/i.test(rawRest);

  const cleanedTarget = rawRest
    .replace(/\s+(?:en\s+el\s+|del\s+)?(?:right\s*dock|dock|bottom\s*drawer|drawer\s+inferior)$/i, '')
    .replace(/^(?:(?:el|la|los|las)\s+)?(?:(?:panel|pesta[ñn]a|tab)\s+(?:de\s+)?)?/i, '')
    .replace(/^(?:el|la|los|las)\s+/i, '')
    .trim();

  // Never hijack numeric panels like "cierra el panel 1"
  if (!cleanedTarget || /^\d+$/.test(cleanedTarget)) return null;

  const hasExplicitPanelOrDockCue = hasPanelPrefix || hasDockSuffix;

  for (const spec of DOCK_PANEL_ALIASES) {
    if (spec.cueLevel === 'strict' && !hasExplicitPanelOrDockCue) continue;
    if (spec.cueLevel === 'non_open' && operation === 'open' && !hasExplicitPanelOrDockCue) continue;
    if (spec.pattern.test(cleanedTarget)) {
      const region: 'right-dock' | 'bottom-drawer' = hasBottomCue ? 'bottom-drawer' : 'right-dock';
      const action: ControlDockAction = {
        type: 'control_dock',
        operation,
        panel: spec.panel,
        region,
      };
      const replyVerb =
        operation === 'close' ? 'Cerrando' : operation === 'focus' ? 'Enfocando' : 'Abriendo';
      return {
        intentId: `director.dock_${operation}_${spec.panel}`,
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `${replyVerb} el panel de ${spec.labelEs}.`,
        idempotent: true,
      };
    }
  }

  return null;
}

function matchThreadLayoutAction(
  clause: string,
  options?: DirectorUiIntentOptions
): DirectorUiIntentParseResult {
  const stage = options?.stage;
  const openEntries = resolveStageOpenEntries(stage, options?.activeThreads);
  const isChatSplitMode =
    stage?.workMode === 'chat' &&
    (stage.splitPaneCount > 1 || openEntries.length > 1);
  const mentionsTerminal = /\b(?:terminal|terminales|consola|consolas|powershell)\b/i.test(clause);

  // 1. Equalize thread splits
  const equalizeExplicitRe =
    /^(?:iguala|igualar|igual[aá]|auto[- ]?ajust\w*|equilibra|nivela|empareja)\s+(?:los\s+|las\s+)?(?:splits?|hilos?|threads?|paneles\s+de\s+(?:hilos|threads))$/i;
  const equalizeGenericRe =
    /^(?:iguala|igualar|igual[aá]|auto[- ]?ajust\w*|equilibra|nivela|empareja)\s+(?:los\s+|las\s+)?(?:paneles|vistas)(?:\s+divididos?)?$/i;

  if (!mentionsTerminal && (equalizeExplicitRe.test(clause) || (isChatSplitMode && equalizeGenericRe.test(clause)))) {
    return {
      match: {
        intentId: 'director.thread_equalize',
        tier: 'tier_a_zero_ipc',
        actions: [{ type: 'control_thread_layout', operation: 'equalize' }],
        reply: 'Igualando el tamaño de los paneles de hilos.',
        idempotent: true,
      },
    };
  }

  // 2. Close current split
  const closeSplitRe = new RegExp(
    `^(?:${HIDE_VERB_SOURCE})\\s+(?:(?:este|el|la)\\s+)?(?:split|panel\\s+dividido|divisi[oó]n)(?:\\s+(?:actual|enfocad[oa]))?$`,
    'i'
  );
  if (closeSplitRe.test(clause)) {
    return {
      match: {
        intentId: 'director.thread_close_split',
        tier: 'tier_a_zero_ipc',
        actions: [{ type: 'control_thread_layout', operation: 'close_split' }],
        reply: 'Cerrando el panel dividido actual.',
        idempotent: false,
      },
    };
  }

  // 3. Open empty split picker
  const splitPickerRe =
    /^(?:(?:abre|abrir|abr[ií]|agrega|a[ñn]ade|crea|open)\s+(?:un\s+)?(?:nuevo\s+)?(?:split|panel\s+dividido|espacio\s+dividido)(?:\s+(?:vac[ií]o|en\s+blanco|horizontal(?:mente)?|vertical(?:mente)?))?|(?:divide|dividir|splitea|splitear|separa)\s+(?:la\s+)?(?:pantalla|vista|hilo)(?:\s+(?:horizontal(?:mente)?|vertical(?:mente)?|en\s+dos))?)$/i;
  if (!mentionsTerminal && splitPickerRe.test(clause)) {
    const axis: 'vertical' | 'horizontal' = /\bhorizontal/i.test(clause) ? 'horizontal' : 'vertical';
    return {
      match: {
        intentId: 'director.thread_split_picker',
        tier: 'tier_a_zero_ipc',
        actions: [{ type: 'control_thread_layout', operation: 'split_picker', axis }],
        reply: 'Abriendo un nuevo espacio dividido.',
        idempotent: false,
      },
    };
  }

  // 4. Keep only first N / positional splits (Tier A, zero IPC)
  if (openEntries.length >= 2) {
    const keepFirstNMatch = clause.match(
      /^(?:deja|dej[aá]|qu[eé]date|conserva|mant[eé]n)\s+(?:s[oó]lo\s+|solamente\s+)?(?:con\s+)?(?:los\s+)?(dos|2|tres|3)\s+primeros(?:\s+(?:hilos|threads|splits|paneles))?$/i
    );
    if (keepFirstNMatch) {
      const count = keepFirstNMatch[1] === 'tres' || keepFirstNMatch[1] === '3' ? 3 : 2;
      const kept = openEntries.slice(0, count).map((e) => e.id);
      if (kept.length >= 1) {
        return {
          match: {
            intentId: 'director.thread_keep_only_positional',
            tier: 'tier_a_zero_ipc',
            actions: [{ type: 'control_thread_layout', operation: 'keep_only', threadIds: kept }],
            reply: `Dejando solo los primeros ${kept.length} hilos abiertos.`,
            idempotent: true,
          },
        };
      }
    }

    const keepCurrentRe =
      /^(?:deja|dej[aá]|qu[eé]date|conserva|mant[eé]n)\s+(?:s[oó]lo\s+|solamente\s+)?(?:con\s+)?(?:el|este)\s+(?:hilo|thread|panel|split)\s+(?:actual|enfocado)$/i;
    if (keepCurrentRe.test(clause) && (stage?.focusedThreadId || stage?.selectedThreadId)) {
      const keepId = stage.focusedThreadId || stage.selectedThreadId!;
      return {
        match: {
          intentId: 'director.thread_keep_only_current',
          tier: 'tier_a_zero_ipc',
          actions: [{ type: 'control_thread_layout', operation: 'keep_only', threadIds: [keepId] }],
          reply: 'Dejando solo el hilo actual en pantalla.',
          idempotent: true,
        },
      };
    }

    // Positional focus: "enfoca el segundo hilo", "enfoca el panel izquierdo", "cambia al segundo split"
    const posFocusMatch = clause.match(
      new RegExp(
        `^(?:${FOCUS_VERB_SOURCE}|cambia(?:te)?\\s+al|ve\\s+al|pasa\\s+al|abre|abr[ií]|mu[eé]strame|mostr[aá]me)\\s+(?:(?:el|la|al)\\s+)?(?:(primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|[uú]ltim[oa]|izquierd[ao]|derech[ao])\\s+(?:hilo|thread|split|panel)|(?:hilo|thread|split|panel)\\s+(?:de\\s+la\\s+)?(1|2|3|4|uno|dos|tres|cuatro|izquierd[ao]|derech[ao]))$`,
        'i'
      )
    );
    if (!mentionsTerminal && posFocusMatch) {
      const ordRaw = posFocusMatch[1] || posFocusMatch[2];
      const idx = resolveOrdinalIndex(ordRaw, openEntries.length);
      if (idx !== null && openEntries[idx]) {
        const entry = openEntries[idx];
        return {
          match: {
            intentId: 'director.thread_focus_positional',
            tier: 'tier_a_zero_ipc',
            actions: [{ type: 'control_thread_layout', operation: 'open', threadId: entry.id }],
            reply: `Enfocando "${entry.title}".`,
            idempotent: true,
          },
        };
      }
    }

    // Positional remove from split: "cierra el tercer split", "quita el primer hilo del split", "minimiza el tercer hilo"
    const posRemoveMatch = clause.match(
      new RegExp(
        `^(?:${HIDE_VERB_SOURCE}|saca|sacar)\\s+(?:(?:el|la)\\s+)?(?:(primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|[uú]ltim[oa]|izquierd[ao]|derech[ao])\\s+(?:hilo|thread|split|panel)|(?:hilo|thread|split|panel)\\s+(?:de\\s+la\\s+)?(1|2|3|4|uno|dos|tres|cuatro|izquierd[ao]|derech[ao]))(?:\\s+del\\s+split)?$`,
        'i'
      )
    );
    if (!mentionsTerminal && posRemoveMatch) {
      const ordRaw = posRemoveMatch[1] || posRemoveMatch[2];
      const isPlainNumberPanel =
        /\bpanel\s+\d+$/i.test(clause) && !/\b(?:split|hilo|thread)\b/i.test(clause);
      if (!isPlainNumberPanel) {
        const idx = resolveOrdinalIndex(ordRaw, openEntries.length);
        if (idx !== null && openEntries[idx]) {
          const entry = openEntries[idx];
          return {
            match: {
              intentId: 'director.thread_remove_positional',
              tier: 'tier_a_zero_ipc',
              actions: [
                { type: 'control_thread_layout', operation: 'remove_from_split', threadId: entry.id },
              ],
              reply: `Quitando "${entry.title}" del split.`,
              idempotent: true,
            },
          };
        }
      }
    }
  }

  // 5. Remove open thread by title fragment from split (strictly open-pane lookup, zero IPC)
  const removeNamedMatch = clause.match(
    new RegExp(
      `^(?:${HIDE_VERB_SOURCE}|saca|sacar)\\s+(?:el\\s+)?(?:hilo|thread|chat)\\s+(?:de\\s+|sobre\\s+)?(.+?)(?:\\s+del\\s+split)?$`,
      'i'
    )
  );
  if (removeNamedMatch && openEntries.length >= 2) {
    const query = stripTrailingPunct(removeNamedMatch[1]);
    const hit = matchWarmThread(query, stage, options?.activeThreads, true);
    if (hit.threadId) {
      return {
        match: {
          intentId: 'director.thread_remove_open_named',
          tier: 'tier_a_zero_ipc',
          actions: [
            { type: 'control_thread_layout', operation: 'remove_from_split', threadId: hit.threadId },
          ],
          reply: `Quitando "${hit.title}" del split.`,
          idempotent: true,
        },
      };
    }
  }

  // 6. Split-open an existing thread by topic (Tier A if warm match, Tier B otherwise)
  const splitNamedMatch =
    clause.match(
      /^(?:splitea|splitear|splite[aá]|divide(?:\s+con)?|pon(?:me)?\s+al\s+lado|abre\s+al\s+lado|abre\s+en\s+split|mu[eé]strame\s+al\s+lado|mostr[aá]me\s+al\s+lado|mu[eé]strame\s+en\s+split)\s+(?:(?:el|la)\s+)?(?:hilo|thread|chat|conversaci[oó]n)\s+(?:de\s+|sobre\s+|llamad[oa]\s+)?(.+)$/i
    ) ||
    clause.match(
      /^(?:abre|abrir|abr[ií]|mu[eé]strame|mostr[aá]me|pon(?:me)?)\s+(?:el\s+|ese\s+)?(?:hilo|thread|chat)\s+(?:de\s+|sobre\s+|llamad[oa]\s+)?(.+?)\s+(?:al\s+lado|en\s+split|dividido)$/i
    );

  if (splitNamedMatch) {
    const rawTarget = stripTrailingPunct(splitNamedMatch[1]);
    const axis: 'vertical' | 'horizontal' = /\bhorizontal/i.test(rawTarget) ? 'horizontal' : 'vertical';
    const query = rawTarget
      .replace(/\s+(?:en\s+)?(?:horizontal(?:mente)?|vertical(?:mente)?)$/i, '')
      .trim();
    if (query.length >= 2 && !/^(?:nuevo|actual|esto|eso|uno|un)$/i.test(query)) {
      const warm = matchWarmThread(query, stage, options?.activeThreads, false);
      if (warm.ambiguous) {
        return { match: null, rejectReason: 'ambiguous_thread' };
      }
      if (warm.threadId) {
        return {
          match: {
            intentId: 'director.thread_split_open_warm',
            tier: 'tier_a_zero_ipc',
            actions: [
              { type: 'control_thread_layout', operation: 'split_open', threadId: warm.threadId, axis },
            ],
            reply: `Mostrando "${warm.title}" en panel dividido.`,
            idempotent: true,
          },
        };
      }
      return {
        match: {
          intentId: 'director.thread_split_open_lookup',
          tier: 'tier_b_cached_lookup',
          actions: [{ type: 'control_thread_layout', operation: 'split_open', query, axis }],
          reply: `Abriendo el hilo "${query}" en panel dividido.`,
          idempotent: true,
          requiresThreadLookup: true,
        },
      };
    }
  }

  // 7. Focus / Open existing thread by topic (STRICTLY definite article — never "abre un hilo"!)
  const focusNamedMatch = clause.match(
    new RegExp(
      `^(?:${FOCUS_VERB_SOURCE}|mu[eé]strame|mostr[aá]me|muestra|ense[ñn]ame|cambia(?:te)?\\s+al|ve\\s+al|ir\\s+al|pasa\\s+al|abre|abrir|abr[ií]|abrime|[aá]breme|open|show)\\s+(?:el|al|ese|este)\\s+(?:hilo|thread|chat|conversaci[oó]n)\\s+(?:de\\s+|sobre\\s+|llamad[oa]\\s+)?(.+)$`,
      'i'
    )
  );
  if (focusNamedMatch) {
    const query = stripTrailingPunct(focusNamedMatch[1]);
    if (
      query.length >= 2 &&
      !/^(?:nuevo|actual|esto|eso|uno|un)$/i.test(query) &&
      !/\b(?:con|usando)\s+(?:claude|codex|grok|antigravity|opencode)\b/i.test(query)
    ) {
      const warm = matchWarmThread(query, stage, options?.activeThreads, false);
      if (warm.ambiguous) {
        return { match: null, rejectReason: 'ambiguous_thread' };
      }
      if (warm.threadId) {
        return {
          match: {
            intentId: 'director.thread_focus_warm',
            tier: 'tier_a_zero_ipc',
            actions: [{ type: 'control_thread_layout', operation: 'open', threadId: warm.threadId }],
            reply: `Abriendo "${warm.title}".`,
            idempotent: true,
          },
        };
      }
      return {
        match: {
          intentId: 'director.thread_focus_lookup',
          tier: 'tier_b_cached_lookup',
          actions: [{ type: 'control_thread_layout', operation: 'open', query }],
          reply: `Abriendo el hilo "${query}".`,
          idempotent: true,
          requiresThreadLookup: true,
        },
      };
    }
  }

  return { match: null };
}

const VIEW_ALIASES: Array<{
  view: NavigateViewAction['view'];
  pattern: RegExp;
  labelEs: string;
}> = [
  { view: 'threads', pattern: /^(?:hilos|threads|chats|conversaciones)$/i, labelEs: 'Threads' },
  { view: 'code', pattern: /^(?:c[oó]digo|code)$/i, labelEs: 'Code' },
  { view: 'agents', pattern: /^(?:agentes|agents)$/i, labelEs: 'Agents' },
  { view: 'diffs', pattern: /^(?:diffs?|cambios)$/i, labelEs: 'Diffs' },
  { view: 'tasks', pattern: /^(?:tareas|tasks|tablero(?:\s+de\s+tareas)?|kanban)$/i, labelEs: 'Tasks' },
  { view: 'routines', pattern: /^(?:rutinas|routines)$/i, labelEs: 'Routines' },
  { view: 'campaigns', pattern: /^(?:campa[ñn]as|campaigns)$/i, labelEs: 'Campaigns' },
  { view: 'settings', pattern: /^(?:ajustes|configuraci[oó]n|settings|preferencias)$/i, labelEs: 'Settings' },
  { view: 'marketplace', pattern: /^(?:marketplace|tienda|galer[ií]a|gallery|plugins|extensiones|mods|layouts)$/i, labelEs: 'Marketplace' },
];

function matchNavigateView(
  clause: string,
  options?: DirectorUiIntentOptions
): DirectorUiIntentMatch | null {
  // 1. Named autonomous agent focus ("muéstrame al agente Atlas") — ONLY when matched in warm roster
  const agentFocusMatch = clause.match(
    new RegExp(
      `^(?:${NAV_VERB_SOURCE}|${FOCUS_VERB_SOURCE})\\s+(?:(?:el|al)\\s+)?agente\\s+([a-záéíóúñ0-9_-]+(?:\\s+[a-záéíóúñ0-9_-]+)?)$`,
      'i'
    )
  );
  if (agentFocusMatch && options?.autonomousAgents && options.autonomousAgents.length > 0) {
    const rawName = stripTrailingPunct(agentFocusMatch[1]);
    const folded = foldText(rawName);
    const hits = options.autonomousAgents.filter(
      (ag) => foldText(ag.name) === folded || foldText(ag.name).includes(folded)
    );
    if (hits.length === 1) {
      const ag = hits[0];
      const action: NavigateViewAction = {
        type: 'navigate_view',
        view: 'agents',
        agentId: ag.id,
        agentQuery: ag.name,
      };
      return {
        intentId: 'director.navigate_agent_named',
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `Abriendo Agents enfocado en ${ag.name}.`,
        idempotent: true,
      };
    }
  }

  // 2. Direct view switch across all 9 views
  const navMatch = clause.match(new RegExp(`^(?:${NAV_VERB_SOURCE})\\s+(.+)$`, 'i'));
  if (!navMatch) return null;

  const rawTarget = navMatch[1]
    .replace(/^(?:(?:el|la|los|las|al)\s+)?(?:(?:vista|pantalla|modo|secci[oó]n|parte|pesta[ñn]a)\s+(?:de\s+)?)?/i, '')
    .replace(/^(?:el|la|los|las)\s+/i, '')
    .trim();

  if (!rawTarget) return null;

  for (const spec of VIEW_ALIASES) {
    if (spec.pattern.test(rawTarget)) {
      const action: NavigateViewAction = {
        type: 'navigate_view',
        view: spec.view,
      };
      return {
        intentId: `director.navigate_${spec.view}`,
        tier: 'tier_a_zero_ipc',
        actions: [action],
        reply: `Abriendo la vista ${spec.labelEs}.`,
        idempotent: true,
      };
    }
  }

  return null;
}

function parseSingleDirectorClause(
  rawClause: string,
  options?: DirectorUiIntentOptions
): DirectorUiIntentParseResult {
  const cleaned = stripTrailingPunct(stripLeadingCourtesy(rawClause));
  const veto = checkHardVetoes(cleaned, MAX_SINGLE_CLAUSE_WORDS, MAX_SINGLE_CLAUSE_CHARS);
  if (veto) {
    return { match: null, rejectReason: veto };
  }

  const mat = matchMaterializeVoice(cleaned);
  if (mat) return { match: mat };

  const closeOverlay = matchCloseOverlay(cleaned, options?.stage);
  if (closeOverlay) return { match: closeOverlay };

  const browser = matchBrowserAction(cleaned);
  if (browser) return { match: browser };

  const dock = matchDockOrSidebar(cleaned);
  if (dock) return { match: dock };

  const threadLayout = matchThreadLayoutAction(cleaned, options);
  if (threadLayout.match || threadLayout.rejectReason) {
    return threadLayout;
  }

  const nav = matchNavigateView(cleaned, options);
  if (nav) return { match: nav };

  return { match: null, rejectReason: 'no_match' };
}

/**
 * Evaluates whether a spoken or typed utterance is a high-confidence, reversible
 * Argos Director UI action eligible for L0 deterministic execution.
 * Returns `{ match: null, rejectReason }` on any ambiguity, question, delegation tail,
 * unauthorized specialist context, or non-UI utterance so it falls through cleanly to LLM.
 */
export function parseDirectorUiIntent(
  rawInput: string,
  options?: DirectorUiIntentOptions
): DirectorUiIntentParseResult {
  if (!rawInput || !rawInput.trim()) {
    return { match: null, rejectReason: 'empty' };
  }

  if (options?.directorAuthorized === false) {
    return { match: null, rejectReason: 'veto_director_unauthorized' };
  }

  const sttNormalized = normalizeSpanishVoiceStt(rawInput).normalized || rawInput.trim();
  const polarity = analyzeClausePolarity(sttNormalized);
  if (polarity.isEntireUtteranceNegated) {
    return { match: null, rejectReason: 'veto_negated' };
  }

  const working = stripTrailingPunct(
    polarity.hasMixedPolarity ? polarity.affirmativeText : sttNormalized
  );

  // Run global vetoes on full utterance before splitting compound clauses so
  // "ve a agentes y dime cuáles están corriendo" or "abre localhost:5173 y testea el login"
  // are ALWAYS vetoed as a whole.
  const globalVeto = checkHardVetoes(working, MAX_COMPOUND_WORDS, MAX_COMPOUND_CHARS);
  if (globalVeto) {
    return { match: null, rejectReason: globalVeto };
  }

  // Try bounded 2-clause UI chain first ("oculta la barra izquierda y abre diffs")
  const compoundParts = working.split(COMPOUND_SPLIT_RE).map((p) => p.trim()).filter(Boolean);
  if (compoundParts.length === 2) {
    const first = parseSingleDirectorClause(compoundParts[0], options);
    const second = parseSingleDirectorClause(compoundParts[1], options);
    if (
      first.match &&
      second.match &&
      first.match.tier === 'tier_a_zero_ipc' &&
      second.match.tier === 'tier_a_zero_ipc'
    ) {
      return {
        match: {
          intentId: `director.compound:${first.match.intentId}+${second.match.intentId}`,
          tier: 'tier_a_zero_ipc',
          actions: [...first.match.actions, ...second.match.actions],
          reply: `${first.match.reply} ${second.match.reply}`.trim(),
          idempotent: first.match.idempotent && second.match.idempotent,
        },
      };
    }
    // If one side looks like a UI command and the other does not, explicitly veto compound hijack
    if (first.match || second.match) {
      return { match: null, rejectReason: 'veto_compound_contaminated' };
    }
  }

  return parseSingleDirectorClause(working, options);
}
