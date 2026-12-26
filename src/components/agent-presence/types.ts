import {
  deriveStudioBot3DConfig,
  sanitizeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotAction,
  type StudioBotActivityState,
  type StudioBotCameraPreset,
  type StudioBotEmotion,
} from './studio3d/types';
import type { Studio3DLivePriority } from './studio3d/studio3dLiveBudget';

export type {
  StudioBot3DConfig,
  StudioBotAction,
  StudioBotActivityState,
  StudioBotCameraPreset,
  StudioBotEmotion,
  Studio3DLivePriority,
};

export type AvatarForm =
  | 'squircle'
  | 'circle'
  | 'blob'
  | 'drop'
  | 'hex'
  | 'shield'
  | 'capsule'
  | 'diamond';

export type AvatarEyes = 'oval' | 'dot' | 'squint' | 'visor' | 'spark';

export type AvatarAura = 'none' | 'pulse' | 'orbit' | 'matrix' | 'scan';

export type AvatarAccessory = 'none' | 'crown' | 'wizard' | 'cap' | 'headphones' | 'glasses';

export type AvatarState = 'idle' | 'running' | 'needsYou' | 'error';

export type AvatarMood = 'idle' | 'curious' | 'greeting' | 'excited';

export type AvatarVariant = 'avatar' | 'hero' | 'card';

export type AvatarCharacterArchetype =
  | 'coordinator'
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'arctic'
  | 'watcher';

export const AVATAR_CHARACTER_ARCHETYPES: readonly AvatarCharacterArchetype[] = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

export interface AvatarCharacterSelection {
  packId: string;
  archetype: AvatarCharacterArchetype;
}

export interface AvatarChoice {
  form: AvatarForm;
  swatch: number;
  eyes: AvatarEyes;
  aura?: AvatarAura;
  accessory?: AvatarAccessory;
  /** `'studio3d'` renders the interactive 3D Kite Pod bot; `'character'` renders a PixelFX pack character; `'companion'` or legacy omitted object renders 2D geometric SVG. */
  kind?: 'studio3d' | 'companion' | 'character' | string;
  /** Selected PixelFX pack + archetype when `kind === 'character'`. */
  character?: AvatarCharacterSelection;
  /** Parametric 3D Studio bot configuration when `kind === 'studio3d'`. */
  studio3d?: StudioBot3DConfig;
}

const VALID_CHARACTER_PACK_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isValidAvatarCharacterSelection(
  raw: unknown
): raw is AvatarCharacterSelection {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.packId !== 'string' || !VALID_CHARACTER_PACK_SLUG_RE.test(obj.packId)) {
    return false;
  }
  return (
    typeof obj.archetype === 'string' &&
    (AVATAR_CHARACTER_ARCHETYPES as readonly string[]).includes(obj.archetype)
  );
}

export interface AgentAvatarProps {
  id?: string;
  name?: string;
  avatar?: AvatarChoice | string | null;
  choice?: AvatarChoice | string | null;
  size?: number;
  state?: AvatarState;
  mood?: AvatarMood;
  emotion?: StudioBotEmotion;
  variant?: AvatarVariant;
  interactive?: boolean;
  allowOrbit?: boolean;
  studioRenderMode?: 'live' | 'snapshot';
  livePriority?: Studio3DLivePriority;
  activityState?: StudioBotActivityState;
  voiceLevel?: number;
  cameraPreset?: StudioBotCameraPreset;
  actionRequest?: { action: StudioBotAction; seq: number } | null;
  onStudioReady?: () => void;
  triggerKey?: string | number;
  label?: string;
  className?: string;
}

export const LEGACY_FORMS: AvatarForm[] = [
  'squircle',
  'circle',
  'blob',
  'drop',
  'hex',
  'shield',
];

export const FORMS: AvatarForm[] = [
  ...LEGACY_FORMS,
  'capsule',
  'diamond',
];

export const EYES: AvatarEyes[] = ['oval', 'dot', 'squint', 'visor', 'spark'];

export const AURAS: AvatarAura[] = ['none', 'pulse', 'orbit', 'matrix', 'scan'];

export const ACCESSORIES: AvatarAccessory[] = [
  'none',
  'crown',
  'wizard',
  'cap',
  'headphones',
  'glasses',
];

export const FORM_NAMES: Record<AvatarForm, string> = {
  squircle: 'Square',
  circle: 'Round',
  blob: 'Blob',
  drop: 'Drop',
  hex: 'Hex',
  shield: 'Shield',
  capsule: 'Capsule',
  diamond: 'Diamond',
};

export const EYE_NAMES: Record<AvatarEyes, string> = {
  oval: 'Oval',
  dot: 'Dot',
  squint: 'Squint',
  visor: 'Visor',
  spark: 'Spark',
};

export const AURA_NAMES: Record<AvatarAura, string> = {
  none: 'None',
  pulse: 'Halo',
  orbit: 'Orbit',
  matrix: 'Sparks',
  scan: 'Radar',
};

export const ACCESSORY_NAMES: Record<AvatarAccessory, string> = {
  none: 'None',
  crown: 'Crown',
  wizard: 'Wizard',
  cap: 'Cap',
  headphones: 'Headset',
  glasses: 'Goggles',
};

export const FORM_CENTERS: Record<AvatarForm, { x: number; y: number }> = {
  squircle: { x: 50, y: 51 },
  circle: { x: 50, y: 50 },
  hex: { x: 50, y: 50 },
  blob: { x: 49, y: 50 },
  drop: { x: 52, y: 57 },
  shield: { x: 50, y: 61 },
  capsule: { x: 50, y: 50 },
  diamond: { x: 50, y: 50 },
};

function roundedPolygon(points: [number, number][], radius: number): string {
  const n = points.length;
  const project = (p1: [number, number], p2: [number, number]): [number, number] => {
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const dist = Math.hypot(dx, dy);
    if (dist === 0) return p1;
    const factor = Math.min(radius, dist / 2) / dist;
    return [p1[0] + dx * factor, p1[1] + dy * factor];
  };

  let d = '';
  for (let i = 0; i < n; i += 1) {
    const cur = points[i];
    const prev = points[(i + n - 1) % n];
    const next = points[(i + 1) % n];
    const pPrev = project(cur, prev);
    const pNext = project(cur, next);
    d += i === 0 ? `M ${pPrev[0]} ${pPrev[1]}` : ` L ${pPrev[0]} ${pPrev[1]}`;
    d += ` Q ${cur[0]} ${cur[1]} ${pNext[0]} ${pNext[1]}`;
  }
  return `${d} Z`;
}

export function getFormPath(form: AvatarForm): string {
  switch (form) {
    case 'squircle':
      return roundedPolygon([[0, 0], [100, 0], [100, 100], [0, 100]], 30);
    case 'circle':
      return 'M 50 0 A 50 50 0 1 1 49.99 0 Z';
    case 'blob':
      return [
        'M 50 2',
        'C 78 2 98 14 98 38',
        'C 98 60 100 75 86 87',
        'C 68 100 33 102 15 93',
        'C -1 87 0 62 2 42',
        'C 4 20 24 2 50 2',
        'Z',
      ].join(' ');
    case 'drop':
      return [
        'M 6 6',
        'C 62 2 98 20 98 55',
        'C 98 80 80 98 55 98',
        'C 20 98 2 62 6 6',
        'Z',
      ].join(' ');
    case 'hex':
      return roundedPolygon([[26, 4], [74, 4], [99, 50], [74, 96], [26, 96], [1, 50]], 9);
    case 'shield':
      return roundedPolygon([[50, 1], [99, 95], [1, 95]], 24);
    case 'capsule':
      return [
        'M 12 34',
        'C 12 13 27 4 50 4',
        'C 73 4 88 13 88 34',
        'L 88 66',
        'C 88 87 73 96 50 96',
        'C 27 96 12 87 12 66',
        'Z',
      ].join(' ');
    case 'diamond':
      return roundedPolygon([[50, 2], [97, 50], [50, 98], [3, 50]], 20);
    default:
      return roundedPolygon([[0, 0], [100, 0], [100, 100], [0, 100]], 30);
  }
}

function fnv1a(str: string): number {
  let hash = 2166136261;
  const s = (str || '').toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    hash = Math.imul(hash ^ (s.charCodeAt(i) & 255), 16777619) >>> 0;
  }
  return hash >>> 0;
}

const PALETTE_COUNT = 12;

export function deriveAvatarChoice(
  id: string,
  choice?: AvatarChoice | string | null
): AvatarChoice {
  const h = fnv1a(id);
  const fallbackForm = FORMS[((h % FORMS.length) + FORMS.length) % FORMS.length] ?? 'squircle';
  const fallbackSwatch = Math.floor(h / 8) % PALETTE_COUNT;
  const fallbackEyes =
    EYES[((Math.floor(h / 96) % EYES.length) + EYES.length) % EYES.length] ?? 'oval';

  if (choice) {
    if (typeof choice === 'string') {
      try {
        const parsed = JSON.parse(choice);
        if (parsed && typeof parsed === 'object') {
          return deriveAvatarChoice(id, parsed as AvatarChoice);
        }
      } catch {
        // Fallback to deterministic id hash if string is not JSON
      }
    } else if (typeof choice === 'object') {
      const swatch = Number.isFinite(choice.swatch)
        ? ((Math.trunc(choice.swatch) % PALETTE_COUNT) + PALETTE_COUNT) % PALETTE_COUNT
        : fallbackSwatch;
      const form = FORMS.includes(choice.form) ? choice.form : fallbackForm;
      const eyes = EYES.includes(choice.eyes) ? choice.eyes : fallbackEyes;
      const aura = choice.aura && AURAS.includes(choice.aura) ? choice.aura : 'none';
      const accessory =
        choice.accessory && ACCESSORIES.includes(choice.accessory) ? choice.accessory : 'none';
      const hasValidCharacter =
        (choice.kind === 'character' || choice.kind === undefined) &&
        isValidAvatarCharacterSelection(choice.character);
      const isStudio3D =
        choice.kind === 'studio3d' ||
        (choice.kind === undefined &&
          !hasValidCharacter &&
          choice.studio3d !== undefined &&
          typeof choice.studio3d === 'object' &&
          choice.studio3d !== null);

      return {
        form,
        swatch,
        eyes,
        ...(aura !== 'none' || choice.aura === 'none' ? { aura } : {}),
        ...(accessory !== 'none' ? { accessory } : {}),
        ...(hasValidCharacter && choice.character
          ? {
              kind: 'character' as const,
              character: {
                packId: choice.character.packId,
                archetype: choice.character.archetype,
              },
            }
          : isStudio3D
            ? {
                kind: 'studio3d' as const,
                studio3d: sanitizeStudioBot3DConfig(
                  choice.studio3d,
                  deriveStudioBot3DConfig(id)
                ),
              }
            : {}),
      };
    }
  }

  return {
    form: fallbackForm,
    swatch: fallbackSwatch,
    eyes: fallbackEyes,
    aura: 'none',
    accessory: 'none',
    kind: 'studio3d',
    studio3d: deriveStudioBot3DConfig(id),
  };
}
