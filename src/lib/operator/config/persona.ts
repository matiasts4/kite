import type {
  ArgosPersonaConfig,
  ArgosMemoryNote,
  ArgosTone,
  ArgosBrevity,
  ArgosFigureId,
  ArgosFigureDescriptor,
  OperatorProviderConfig,
} from './types';
import {
  ARGOS_PRIMARY_AGENT_ID,
  getCachedArgosMindContext,
  loadArgosMindContext,
  syncArgosMemoryToAgentMind,
  type ArgosMindContext,
} from '../argosIdentity';
import { legacyOperatorMemoryNotesStorageKey } from '../../kiteLegacyIds';

export { ARGOS_PRIMARY_AGENT_ID };

export const ARGOS_FIGURE_OPTIONS: readonly ArgosFigureDescriptor[] = [
  {
    id: 'argos-emblem',
    label: 'Emblema Argos',
    blurb: 'Perfil escultórico de Argos con visor óptico que sigue el cursor y modula con tu voz',
    category: 'identity',
    renderer: 'emblem',
    shaderMode: 0,
    resourceTier: 'optimized',
    resourceLabel: 'Identidad · Óptica',
  },
  {
    id: 'optical-aperture',
    label: 'Diafragma Óptico',
    blurb: 'Obturador mecánico de 8 láminas anodizadas que abre, gira al pensar y respira al hablar',
    category: 'instrument',
    renderer: 'webgl',
    shaderMode: 1,
    resourceTier: 'optimized',
    resourceLabel: 'Instrumento · Óptico',
  },
  {
    id: 'dot-matrix',
    label: 'Matriz LED',
    blurb: 'Chasis mate con matriz 9×9 de micro-LEDs: radar al pensar, ondas al oír y EQ al hablar',
    category: 'instrument',
    renderer: 'webgl',
    shaderMode: 2,
    resourceTier: 'optimized',
    resourceLabel: 'Instrumento · LED',
  },
  {
    id: 'radial-scope',
    label: 'Osciloscopio',
    blurb: 'Dial polar vectorial de estudio con escala graduada y espectro acústico limpio',
    category: 'instrument',
    renderer: 'webgl',
    shaderMode: 3,
    resourceTier: 'optimized',
    resourceLabel: 'Instrumento · Vector',
  },
  {
    id: 'particle-swarm',
    label: 'Enjambre 3D',
    blurb: 'Constelación magnética en espacio libre que se ordena en hélice al pensar y vibra con voz',
    category: 'generative',
    renderer: 'webgl',
    shaderMode: 4,
    resourceTier: 'optimized',
    resourceLabel: 'Generativo · 3D',
  },
  {
    id: 'acoustic-ribbons',
    label: 'Hilos Acústicos',
    blurb: 'Cintas armónicas 3D suspendidas en el aire sin esfera plástica ni brillo artificial',
    category: 'generative',
    renderer: 'webgl',
    shaderMode: 5,
    resourceTier: 'optimized',
    resourceLabel: 'Generativo · Hilos',
  },
  {
    id: 'ink-flux',
    label: 'Tinta Fluida',
    blurb: 'Silueta orgánica mate de tinta viva con capas editoriales que mutan con cada estado',
    category: 'generative',
    renderer: 'webgl',
    shaderMode: 6,
    resourceTier: 'optimized',
    resourceLabel: 'Generativo · Fluido',
  },
  {
    id: 'visor-monolith',
    label: 'Monolito Visor',
    blurb: 'Cápsula de obsidiana mate con visor sobrio que parpadea, sigue tu mirada y ecualiza voz',
    category: 'companion',
    renderer: 'webgl',
    shaderMode: 7,
    resourceTier: 'optimized',
    resourceLabel: 'Compañero · Gestos',
  },
] as const;

export type ResolvedArgosFigureId = ArgosFigureId;
export type ResolvedZedFigureId = ResolvedArgosFigureId;
export const ZED_FIGURE_OPTIONS = ARGOS_FIGURE_OPTIONS;

const VALID_ARGOS_FIGURES = new Set<ArgosFigureId>(ARGOS_FIGURE_OPTIONS.map((item) => item.id));

const LEGACY_ARGOS_FIGURE_MIGRATION: Record<string, ArgosFigureId> = {
  // Retired sphere modes (T14 -> T22 complete replacement)
  'plasma-orb': 'argos-emblem',
  ferrofluid: 'ink-flux',
  'frosted-sphere': 'visor-monolith',
  'eclipse-halo': 'optical-aperture',
  'silk-wave': 'acoustic-ribbons',
  'crystal-prism': 'argos-emblem',
  'orbital-gyro': 'radial-scope',
  'chromatic-pearl': 'particle-swarm',
  // Earlier legacy IDs
  'theme-sync': 'argos-emblem',
  'aurora-ring': 'radial-scope',
  'acoustic-pulse': 'acoustic-ribbons',
  'kite-crest': 'argos-emblem',
  'isometric-construct': 'optical-aperture',
  'kinetic-ring': 'radial-scope',
  'orbital-constellation': 'particle-swarm',
  'pixel-companion': 'dot-matrix',
  'editorial-botanical': 'ink-flux',
};

export function sanitizeArgosFigure(figure?: string | null): ArgosFigureId {
  if (figure && VALID_ARGOS_FIGURES.has(figure as ArgosFigureId)) {
    return figure as ArgosFigureId;
  }
  if (figure && figure in LEGACY_ARGOS_FIGURE_MIGRATION) {
    return LEGACY_ARGOS_FIGURE_MIGRATION[figure];
  }
  return 'argos-emblem';
}

export const sanitizeZedFigure = sanitizeArgosFigure;

export function resolveArgosFigure(figure?: ArgosFigureId | null): ResolvedArgosFigureId {
  return sanitizeArgosFigure(figure);
}

export const resolveZedFigure = resolveArgosFigure;

export function getArgosFigureDescriptor(figure?: ArgosFigureId | null): ArgosFigureDescriptor {
  const safe = sanitizeArgosFigure(figure);
  return ARGOS_FIGURE_OPTIONS.find((item) => item.id === safe) ?? ARGOS_FIGURE_OPTIONS[0];
}

export function isEmblemArgosFigure(figure?: ArgosFigureId | null): boolean {
  return getArgosFigureDescriptor(figure).renderer === 'emblem';
}

export function getArgosFigureShaderMode(figure?: ArgosFigureId | null): number {
  return getArgosFigureDescriptor(figure).shaderMode;
}

export const getZedFigureShaderMode = getArgosFigureShaderMode;

/**
 * Migrate stored legacy default names ('Zed', 'Seth', or blank) to canonical 'Argos'
 * while preserving any custom user-chosen assistant name.
 */
export function migrateLegacyPersonaName(rawName?: string | null): string {
  const trimmed = (rawName ?? '').trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'zed' || lower === 'seth') {
    return 'Argos';
  }
  return trimmed;
}

export const DEFAULT_ARGOS_PERSONA: ArgosPersonaConfig = {
  name: 'Argos',
  voice: 'Ara',
  tone: 'crisp',
  brevity: 'one-breath',
  language: 'es',
  builderCallMe: '',
  standingInstructions: '',
  rememberBetweenCalls: true,
  afterCallMode: 'summary+decisions',
  figure: 'argos-emblem',
};

export const DEFAULT_ZED_PERSONA: ArgosPersonaConfig = DEFAULT_ARGOS_PERSONA;

const MEMORY_NOTES_STORAGE_KEY = 'kite.zed.memoryNotes.v1';

export function loadArgosMemoryNotes(): ArgosMemoryNote[] {
  try {
    let raw = localStorage.getItem(MEMORY_NOTES_STORAGE_KEY);
    if (!raw) {
      const legacyKey = legacyOperatorMemoryNotesStorageKey();
      raw = localStorage.getItem(legacyKey);
      if (raw) {
        localStorage.setItem(MEMORY_NOTES_STORAGE_KEY, raw);
        localStorage.removeItem(legacyKey);
      }
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx): ArgosMemoryNote | null => {
        if (typeof item === 'string') {
          return {
            id: `mem-legacy-${idx}`,
            content: item,
            createdAt: new Date().toISOString(),
          };
        }
        if (item && typeof item === 'object' && typeof item.content === 'string') {
          return {
            id: typeof item.id === 'string' ? item.id : `mem-${idx}-${Date.now()}`,
            content: item.content,
            createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
            workspace: typeof item.workspace === 'string' ? item.workspace : undefined,
          };
        }
        return null;
      })
      .filter((n): n is ArgosMemoryNote => n !== null);
  } catch {
    return [];
  }
}

export const loadZedMemoryNotes = loadArgosMemoryNotes;

export function saveArgosMemoryNotes(notes: ArgosMemoryNote[]): void {
  const prevContents = new Set(loadArgosMemoryNotes().map((n) => n.content.trim()));
  try {
    localStorage.setItem(MEMORY_NOTES_STORAGE_KEY, JSON.stringify(notes.slice(0, 50)));
  } catch (err) {
    console.warn('[persona] Failed saving Argos memory notes to localStorage:', err);
  }
  const addedNotes = notes.filter((n) => n.content.trim() && !prevContents.has(n.content.trim()));
  if (addedNotes.length > 0) {
    void (async () => {
      for (const note of addedNotes) {
        try {
          await syncArgosMemoryToAgentMind(note.content, note.workspace);
        } catch (err) {
          console.warn('[persona] Failed syncing memory note to Argos agent mind:', err);
        }
      }
    })();
  }
}

export const saveZedMemoryNotes = saveArgosMemoryNotes;

export function buildArgosOpeningPreview(persona: ArgosPersonaConfig): string {
  const assistantName = persona.name.trim() || 'Argos';
  const callMe = persona.builderCallMe.trim();
  const isEs = persona.language === 'es' || persona.language === 'auto';

  if (isEs) {
    const greeting = callMe ? `Listo, ${callMe}.` : 'Listo.';
    if (persona.tone === 'warm' || persona.tone === 'chill') {
      return `Hola${callMe ? ` ${callMe}` : ''}, soy ${assistantName}. Tengo el contexto del proyecto activo, ¿qué desplegamos ahora?`;
    }
    if (persona.tone === 'direct') {
      return `${greeting} ${assistantName} en línea. Indica la acción o subagente a lanzar.`;
    }
    if (persona.tone === 'calm') {
      return `${greeting} ${assistantName} conectado al workspace. Dime qué terminales o tareas quieres coordinar.`;
    }
    return `${greeting} Soy ${assistantName}. ¿Qué terminales, prompts o agentes ejecutamos?`;
  }

  const greetingEn = callMe ? `Ready, ${callMe}.` : 'Ready.';
  if (persona.tone === 'warm' || persona.tone === 'chill') {
    return `Hey${callMe ? ` ${callMe}` : ''}, ${assistantName} here. I have the active project context—what are we shipping next?`;
  }
  if (persona.tone === 'direct') {
    return `${greetingEn} ${assistantName} online. State the action or subagent to dispatch.`;
  }
  return `${greetingEn} ${assistantName} connected. Which terminals, prompts, or subagents should we run?`;
}

export const buildZedOpeningPreview = buildArgosOpeningPreview;

export function buildArgosSystemInstructions(
  config: OperatorProviderConfig,
  mindContext?: ArgosMindContext | null
): string {
  const p = config.persona ?? DEFAULT_ARGOS_PERSONA;
  const name = migrateLegacyPersonaName(p.name);
  const effectiveMind = mindContext ?? getCachedArgosMindContext();
  const toneDesc: Record<ArgosTone, string> = {
    calm: 'Steady, unhurried, and composed.',
    crisp: 'Concise, sharp, and technical with zero fluff.',
    warm: 'Collaborative, approachable, and supportive.',
    direct: 'Blunt, immediate, and action-first.',
    chill: 'Relaxed, conversational, and helpful.',
  };
  const brevityDesc: Record<ArgosBrevity, string> = {
    'one-breath': 'Keep spoken/text replies to one short sentence (under 20 words) whenever possible.',
    tight: 'Keep spoken/text replies to one short sentence (under 20 words) whenever possible.',
    normal: 'Keep replies to 1-2 short sentences.',
    thorough: 'Provide complete context and step breakdowns when helpful.',
    detailed: 'Provide complete context and step breakdowns when helpful.',
  };

  const memoryNotes = p.rememberBetweenCalls ? loadArgosMemoryNotes() : [];
  const memoryBlock =
    memoryNotes.length > 0
      ? `Shared Memory Notes:\n${memoryNotes.map((n) => `- ${n.content}`).join('\n')}`
      : '';
  const soulBlock = effectiveMind?.soulText?.trim()
    ? `Argos Soul (SOUL.md):\n${effectiveMind.soulText.trim().slice(0, 800)}`
    : '';
  const userBlock = effectiveMind?.userText?.trim()
    ? `Builder Profile (USER.md):\n${effectiveMind.userText.trim().slice(0, 600)}`
    : '';
  const agentMemoryBlock =
    p.rememberBetweenCalls && effectiveMind?.memoryText?.trim()
      ? `Backend Agent Memory (MEMORY.md):\n${effectiveMind.memoryText.trim().slice(0, 800)}`
      : '';

  return [
    `You are ${name}, the voice & command operator inside Kite Code (Primary Agent Identity: ${ARGOS_PRIMARY_AGENT_ID}).`,
    `Tone: ${toneDesc[p.tone] || toneDesc.crisp}`,
    `Brevity: ${brevityDesc[p.brevity] || brevityDesc['one-breath']}`,
    p.builderCallMe.trim() ? `Address the builder as "${p.builderCallMe.trim()}".` : '',
    p.language && p.language !== 'auto' ? `Preferred response language: ${p.language}.` : '',
    p.standingInstructions.trim()
      ? `Standing Instructions from Builder:\n${p.standingInstructions.trim().slice(0, 600)}`
      : '',
    soulBlock,
    userBlock,
    agentMemoryBlock,
    memoryBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function buildArgosSystemInstructionsWithMind(
  config: OperatorProviderConfig
): Promise<string> {
  let mind: ArgosMindContext | null = null;
  try {
    mind = await loadArgosMindContext();
  } catch (err) {
    console.warn('[persona] Failed loading Argos mind context for system instructions:', err);
  }
  return buildArgosSystemInstructions(config, mind);
}

export const buildZedSystemInstructions = buildArgosSystemInstructions;
