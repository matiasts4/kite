export type AvatarFeatureInk = 'auto' | 'dark' | 'light';

export type AvatarPersonality =
  | 'neutral'
  | 'playful'
  | 'focused'
  | 'calm'
  | 'energetic';

export type AvatarEmotion =
  | 'neutral'
  | 'happy'
  | 'curious'
  | 'working'
  | 'alert'
  | 'error';

export type AvatarAction =
  | 'hop'
  | 'wave'
  | 'spin'
  | 'celebrate'
  | 'pulse'
  | 'nudge';

export const AVATAR_PERSONALITIES: readonly AvatarPersonality[] = [
  'neutral',
  'playful',
  'focused',
  'calm',
  'energetic',
];

export const AVATAR_SWATCHES: readonly { hex: string; name: string }[] = [
  { hex: '#5f6caf', name: 'Periwinkle' },
  { hex: '#38bdf8', name: 'Sky' },
  { hex: '#e07a64', name: 'Terracotta' },
  { hex: '#f59e0b', name: 'Amber' },
  { hex: '#34d399', name: 'Emerald' },
  { hex: '#a78bfa', name: 'Violet' },
  { hex: '#fb7185', name: 'Rose' },
  { hex: '#e8eef5', name: 'Pearl' },
  { hex: '#272b36', name: 'Obsidian' },
];

export const DEFAULT_AVATAR_COLOR = '#5f6caf';

const HEX6_RE = /^#([0-9a-fA-F]{6})$/;
const HEX3_RE = /^#([0-9a-fA-F]{3})$/;

export function isValidHexColor(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return HEX6_RE.test(trimmed) || HEX3_RE.test(trimmed);
}

export function normalizeHexColor(raw: unknown, fallback = DEFAULT_AVATAR_COLOR): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  if (HEX6_RE.test(withHash)) {
    return withHash.toLowerCase();
  }
  const shortMatch = HEX3_RE.exec(withHash);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toLowerCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const safe = normalizeHexColor(hex);
  const n = Number.parseInt(safe.slice(1), 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

export function resolveFeatureInkColor(
  bodyHex: string,
  mode: AvatarFeatureInk = 'auto'
): string {
  if (mode === 'dark') return '#161922';
  if (mode === 'light') return '#f5f7fb';
  const { r, g, b } = hexToRgb(bodyHex);
  const srgb = [r, g, b].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
  return luminance > 0.14 ? '#161922' : '#f5f7fb';
}

export type AvatarForm =
  | 'squircle'
  | 'circle'
  | 'blob'
  | 'drop'
  | 'hex'
  | 'shield'
  | 'capsule'
  | 'diamond'
  | 'star'
  | 'clover';

export type AvatarEyes = 'oval' | 'dot' | 'squint' | 'visor' | 'spark' | 'happy' | 'wink';

export type AvatarAura = 'none' | 'pulse' | 'orbit' | 'matrix' | 'scan';

export type AvatarAccessory =
  | 'none'
  | 'crown'
  | 'wizard'
  | 'cap'
  | 'headphones'
  | 'glasses'
  | 'halo'
  | 'antennae';

export type AvatarShapeFinish =
  | 'glossy'
  | 'matte'
  | 'glass'
  | 'neon'
  | 'gradient'
  | 'outlined';

export type AvatarShapeMouth = 'none' | 'smile' | 'cat' | 'straight' | 'wave';

export type AvatarShapeCheeks = 'none' | 'blush' | 'freckles' | 'vents';

export type AvatarPixelTintMode =
  | 'original'
  | 'hue'
  | 'tint'
  | 'neon'
  | 'monochrome';

export interface AvatarCharacterStyle {
  tintMode: AvatarPixelTintMode;
  tintColor: string;
  flipX: boolean;
  scale: number;
  powerAccent?: string;
}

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

export const AVATAR_SHAPE_FINISHES: readonly AvatarShapeFinish[] = [
  'glossy',
  'matte',
  'glass',
  'neon',
  'gradient',
  'outlined',
];

export const AVATAR_SHAPE_MOUTHS: readonly AvatarShapeMouth[] = [
  'none',
  'smile',
  'cat',
  'straight',
  'wave',
];

export const AVATAR_SHAPE_CHEEKS: readonly AvatarShapeCheeks[] = [
  'none',
  'blush',
  'freckles',
  'vents',
];

export const AVATAR_FEATURE_INKS: readonly AvatarFeatureInk[] = ['auto', 'dark', 'light'];

export const AVATAR_PIXEL_TINT_MODES: readonly AvatarPixelTintMode[] = [
  'original',
  'hue',
  'tint',
  'neon',
  'monochrome',
];

export const DEFAULT_AVATAR_CHARACTER_STYLE: AvatarCharacterStyle = {
  tintMode: 'original',
  tintColor: '#38bdf8',
  flipX: false,
  scale: 1,
};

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
  /** Optional custom hex color for 2D shapes (overrides fixed swatch index when set). */
  customColor?: string;
  /** Optional custom hex accent color for rendered auras (2D shapes and Pixel characters). */
  auraColor?: string;
  /** Surface finish style for 2D shapes. */
  finish?: AvatarShapeFinish;
  /** Feature contrast override for 2D shapes. */
  featureInk?: AvatarFeatureInk;
  /** Mouth style for 2D shapes. */
  mouth?: AvatarShapeMouth;
  /** Cheek accent style for 2D shapes. */
  cheeks?: AvatarShapeCheeks;
  /** Eye size multiplier (0.7..1.35) for 2D shapes. */
  eyeSize?: number;
  /** Eye spacing multiplier (0.75..1.3) for 2D shapes. */
  eyeSpacing?: number;
  /** Motion cadence for 2D shapes and Pixel characters. */
  personality?: AvatarPersonality;
  /** `'character'` renders a PixelFX pack character; `'companion'` or omitted renders 2D geometric SVG. Legacy `'studio3d'` payloads degrade cleanly to 2D geometric SVG. */
  kind?: 'companion' | 'character' | string;
  /** Selected PixelFX pack + archetype when `kind === 'character'`. */
  character?: AvatarCharacterSelection;
  /** Optional visual styling overrides when `kind === 'character'`. */
  characterStyle?: AvatarCharacterStyle;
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

function clampNumeric(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.round(Math.min(max, Math.max(min, raw)) * 100) / 100;
}

export function sanitizeAvatarCharacterStyle(
  raw: unknown
): AvatarCharacterStyle | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const tintMode: AvatarPixelTintMode =
    typeof obj.tintMode === 'string' &&
    (AVATAR_PIXEL_TINT_MODES as readonly string[]).includes(obj.tintMode)
      ? (obj.tintMode as AvatarPixelTintMode)
      : DEFAULT_AVATAR_CHARACTER_STYLE.tintMode;
  const tintColor = normalizeHexColor(obj.tintColor, DEFAULT_AVATAR_CHARACTER_STYLE.tintColor);
  const flipX = Boolean(obj.flipX);
  const scale = clampNumeric(obj.scale, 0.85, 1.2, DEFAULT_AVATAR_CHARACTER_STYLE.scale);
  const powerAccent =
    typeof obj.powerAccent === 'string' && obj.powerAccent.trim()
      ? normalizeHexColor(obj.powerAccent, '')
      : undefined;

  if (
    tintMode === 'original' &&
    !flipX &&
    scale === 1 &&
    !powerAccent &&
    tintColor === DEFAULT_AVATAR_CHARACTER_STYLE.tintColor
  ) {
    return undefined;
  }

  return {
    tintMode,
    tintColor,
    flipX,
    scale,
    ...(powerAccent ? { powerAccent } : {}),
  };
}

export interface AgentAvatarProps {
  id?: string;
  name?: string;
  avatar?: AvatarChoice | string | null;
  choice?: AvatarChoice | string | null;
  size?: number;
  state?: AvatarState;
  mood?: AvatarMood;
  emotion?: AvatarEmotion;
  variant?: AvatarVariant;
  interactive?: boolean;
  actionRequest?: { action: AvatarAction; seq: number } | null;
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
  'star',
  'clover',
];

export const EYES: AvatarEyes[] = [
  'oval',
  'dot',
  'squint',
  'visor',
  'spark',
  'happy',
  'wink',
];

export const AURAS: AvatarAura[] = ['none', 'pulse', 'orbit', 'matrix', 'scan'];

export const ACCESSORIES: AvatarAccessory[] = [
  'none',
  'crown',
  'wizard',
  'cap',
  'headphones',
  'glasses',
  'halo',
  'antennae',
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
  star: 'Star',
  clover: 'Clover',
};

export const EYE_NAMES: Record<AvatarEyes, string> = {
  oval: 'Oval',
  dot: 'Dot',
  squint: 'Squint',
  visor: 'Visor',
  spark: 'Spark',
  happy: 'Happy',
  wink: 'Wink',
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
  halo: 'Halo',
  antennae: 'Antennae',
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
  star: { x: 50, y: 51 },
  clover: { x: 50, y: 51 },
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
    case 'star':
      return roundedPolygon(
        [
          [50, 2],
          [66, 22],
          [94, 24],
          [82, 50],
          [94, 76],
          [66, 78],
          [50, 98],
          [34, 78],
          [6, 76],
          [18, 50],
          [6, 24],
          [34, 22],
        ],
        12
      );
    case 'clover':
      return [
        'M 50 11',
        'C 64 2 88 4 94 22',
        'C 99 36 90 46 89 50',
        'C 90 54 99 64 94 78',
        'C 88 96 64 98 50 89',
        'C 36 98 12 96 6 78',
        'C 1 64 10 54 11 50',
        'C 10 46 1 36 6 22',
        'C 12 4 36 2 50 11',
        'Z',
      ].join(' ');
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
      const rawChoiceRecord = choice as unknown as Record<string, unknown>;
      const legacyStudio3D = rawChoiceRecord.studio3d;
      const legacyStudio3DColor =
        !choice.customColor &&
        typeof legacyStudio3D === 'object' &&
        legacyStudio3D !== null &&
        typeof (legacyStudio3D as Record<string, unknown>).color === 'string'
          ? normalizeHexColor((legacyStudio3D as Record<string, unknown>).color, '')
          : undefined;
      const customColor =
        typeof choice.customColor === 'string' && choice.customColor.trim()
          ? normalizeHexColor(choice.customColor, '')
          : legacyStudio3DColor || undefined;
      const auraColor =
        typeof choice.auraColor === 'string' && choice.auraColor.trim()
          ? normalizeHexColor(choice.auraColor, '')
          : undefined;
      const finish =
        choice.finish && AVATAR_SHAPE_FINISHES.includes(choice.finish)
          ? choice.finish
          : undefined;
      const featureInk =
        choice.featureInk && AVATAR_FEATURE_INKS.includes(choice.featureInk)
          ? choice.featureInk
          : undefined;
      const mouth =
        choice.mouth && AVATAR_SHAPE_MOUTHS.includes(choice.mouth)
          ? choice.mouth
          : undefined;
      const cheeks =
        choice.cheeks && AVATAR_SHAPE_CHEEKS.includes(choice.cheeks)
          ? choice.cheeks
          : undefined;
      const eyeSize =
        typeof choice.eyeSize === 'number'
          ? clampNumeric(choice.eyeSize, 0.7, 1.35, 1)
          : undefined;
      const eyeSpacing =
        typeof choice.eyeSpacing === 'number'
          ? clampNumeric(choice.eyeSpacing, 0.75, 1.3, 1)
          : undefined;
      const personality =
        choice.personality && AVATAR_PERSONALITIES.includes(choice.personality)
          ? choice.personality
          : undefined;
      const hasValidCharacter =
        (choice.kind === 'character' || choice.kind === undefined) &&
        isValidAvatarCharacterSelection(choice.character);
      const characterStyle = hasValidCharacter
        ? sanitizeAvatarCharacterStyle(choice.characterStyle)
        : undefined;

      return {
        form,
        swatch,
        eyes,
        ...(aura !== 'none' || choice.aura === 'none' ? { aura } : {}),
        ...(accessory !== 'none' ? { accessory } : {}),
        ...(customColor ? { customColor } : {}),
        ...(auraColor ? { auraColor } : {}),
        ...(finish && finish !== 'glossy' ? { finish } : {}),
        ...(featureInk && featureInk !== 'auto' ? { featureInk } : {}),
        ...(mouth && mouth !== 'none' ? { mouth } : {}),
        ...(cheeks && cheeks !== 'none' ? { cheeks } : {}),
        ...(eyeSize !== undefined && eyeSize !== 1 ? { eyeSize } : {}),
        ...(eyeSpacing !== undefined && eyeSpacing !== 1 ? { eyeSpacing } : {}),
        ...(personality && personality !== 'neutral' ? { personality } : {}),
        ...(hasValidCharacter && choice.character
          ? {
              kind: 'character' as const,
              character: {
                packId: choice.character.packId,
                archetype: choice.character.archetype,
              },
              ...(characterStyle ? { characterStyle } : {}),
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
  };
}

export function exportAvatarChoiceJson(choice: AvatarChoice): string {
  if (choice.kind === 'character' && choice.character) {
    return JSON.stringify(
      {
        schema: 'kite.avatar.character',
        kind: 'character',
        character: choice.character,
        ...(choice.characterStyle ? { characterStyle: choice.characterStyle } : {}),
        ...(choice.aura && choice.aura !== 'none' ? { aura: choice.aura } : {}),
        ...(choice.auraColor ? { auraColor: choice.auraColor } : {}),
        ...(choice.personality && choice.personality !== 'neutral'
          ? { personality: choice.personality }
          : {}),
      },
      null,
      2
    );
  }
  return JSON.stringify(
    {
      schema: 'kite.avatar.shape2d',
      form: choice.form,
      swatch: choice.swatch,
      eyes: choice.eyes,
      ...(choice.customColor ? { customColor: choice.customColor } : {}),
      ...(choice.finish && choice.finish !== 'glossy' ? { finish: choice.finish } : {}),
      ...(choice.featureInk && choice.featureInk !== 'auto'
        ? { featureInk: choice.featureInk }
        : {}),
      ...(choice.mouth && choice.mouth !== 'none' ? { mouth: choice.mouth } : {}),
      ...(choice.cheeks && choice.cheeks !== 'none' ? { cheeks: choice.cheeks } : {}),
      ...(choice.eyeSize !== undefined && choice.eyeSize !== 1 ? { eyeSize: choice.eyeSize } : {}),
      ...(choice.eyeSpacing !== undefined && choice.eyeSpacing !== 1
        ? { eyeSpacing: choice.eyeSpacing }
        : {}),
      ...(choice.accessory && choice.accessory !== 'none' ? { accessory: choice.accessory } : {}),
      ...(choice.aura && choice.aura !== 'none' ? { aura: choice.aura } : {}),
      ...(choice.auraColor ? { auraColor: choice.auraColor } : {}),
      ...(choice.personality && choice.personality !== 'neutral'
        ? { personality: choice.personality }
        : {}),
    },
    null,
    2
  );
}

export function parseAvatarChoiceJson(
  raw: string,
  fallbackId: string,
  expectedKind?: 'character' | 'companion'
): { ok: true; choice: AvatarChoice } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'Empty JSON payload' };
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Expected a JSON object' };
    }
    if (expectedKind === 'character') {
      if (!isValidAvatarCharacterSelection(parsed.character)) {
        return { ok: false, error: 'Missing valid character pack & archetype' };
      }
      const derived = deriveAvatarChoice(fallbackId, {
        ...(parsed as Partial<AvatarChoice>),
        kind: 'character',
      } as AvatarChoice);
      return { ok: true, choice: derived };
    }
    if (expectedKind === 'companion') {
      const hasShapeField =
        'form' in parsed ||
        'eyes' in parsed ||
        'customColor' in parsed ||
        'swatch' in parsed ||
        'finish' in parsed ||
        'mouth' in parsed ||
        'accessory' in parsed ||
        'aura' in parsed;
      if (!hasShapeField) {
        return { ok: false, error: 'No recognized 2D shape fields found' };
      }
      const next = deriveAvatarChoice(fallbackId, {
        ...(parsed as Partial<AvatarChoice>),
        kind: 'companion',
        character: undefined,
      } as AvatarChoice);
      delete next.kind;
      delete next.character;
      return { ok: true, choice: next };
    }
    const derived = deriveAvatarChoice(fallbackId, parsed as unknown as AvatarChoice);
    return {
      ok: true,
      choice: {
        ...derived,
        ...(derived.customColor
          ? { customColor: normalizeHexColor(derived.customColor, DEFAULT_AVATAR_COLOR) }
          : {}),
      },
    };
  } catch {
    return { ok: false, error: 'Invalid JSON syntax' };
  }
}
