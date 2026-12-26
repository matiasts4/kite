export type StudioBotAppendage =
  | 'kite_wings'
  | 'none'
  | 'soft'
  | 'pointed'
  | 'antennae';

export type StudioBotMaterial =
  | 'flat'
  | 'plush'
  | 'crystal'
  | 'jelly'
  | 'metal'
  | 'plastic'
  | 'pixel'
  | 'lowpoly';

export type StudioBotFeatureInk = 'auto' | 'dark' | 'light';

export type StudioBotEyeShape = 'round' | 'oval' | 'slim' | 'happy' | 'visor';

export type StudioBotMouthStyle = 'smile' | 'cat' | 'straight' | 'none';

export type StudioBotCheeksStyle = 'none' | 'whiskers' | 'blush' | 'vents';

export type StudioBotNoseStyle = 'none' | 'button' | 'triangle';

export type StudioBotHat =
  | 'none'
  | 'beanie'
  | 'cap'
  | 'fedora'
  | 'crown'
  | 'antlers'
  | 'headband';

export type StudioBotGlasses = 'none' | 'round' | 'shades' | 'visor' | 'square';

export type StudioBotAudio = 'none' | 'headphones' | 'earmuffs';

export type StudioBotOutfit =
  | 'none'
  | 'scarf'
  | 'hoodie'
  | 'suit_tie'
  | 'collar_tie';

export type StudioBotPersonality =
  | 'neutral'
  | 'playful'
  | 'focused'
  | 'calm'
  | 'energetic';

export type StudioBotEmotion =
  | 'neutral'
  | 'happy'
  | 'curious'
  | 'working'
  | 'alert'
  | 'error';

export type StudioBotAction =
  | 'hop'
  | 'wave'
  | 'spin'
  | 'celebrate'
  | 'pulse'
  | 'nudge';

export type StudioBotCameraPreset = 'front' | 'threeQuarter' | 'profile';

export type StudioBotActivityState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'writing'
  | 'speaking'
  | 'needsYou'
  | 'error';

export interface StudioBot3DEyesConfig {
  shape: StudioBotEyeShape;
  size: number;
  spacing: number;
  tilt: number;
}

export interface StudioBot3DFaceConfig {
  mouth: StudioBotMouthStyle;
  mouthWidth: number;
  mouthHeight: number;
  cheeks: StudioBotCheeksStyle;
  nose: StudioBotNoseStyle;
}

export interface StudioBot3DAccessoriesConfig {
  hat: StudioBotHat;
  glasses: StudioBotGlasses;
  audio: StudioBotAudio;
  outfit: StudioBotOutfit;
}

export interface StudioBot3DConfig {
  version: 1;
  appendage: StudioBotAppendage;
  material: StudioBotMaterial;
  color: string;
  featureInk: StudioBotFeatureInk;
  eyes: StudioBot3DEyesConfig;
  face: StudioBot3DFaceConfig;
  accessories: StudioBot3DAccessoriesConfig;
  personality: StudioBotPersonality;
}

export type PartialStudioBot3DConfig = {
  version?: number;
  appendage?: StudioBotAppendage;
  material?: StudioBotMaterial;
  color?: string;
  featureInk?: StudioBotFeatureInk;
  eyes?: Partial<StudioBot3DEyesConfig>;
  face?: Partial<StudioBot3DFaceConfig>;
  accessories?: Partial<StudioBot3DAccessoriesConfig>;
  personality?: StudioBotPersonality;
};

export const STUDIO3D_APPENDAGES: readonly StudioBotAppendage[] = [
  'none',
  'soft',
  'pointed',
  'antennae',
  'kite_wings',
];

export const STUDIO3D_MATERIALS: readonly StudioBotMaterial[] = [
  'flat',
  'plush',
  'crystal',
  'jelly',
  'metal',
  'plastic',
  'pixel',
  'lowpoly',
];

export const STUDIO3D_FEATURE_INKS: readonly StudioBotFeatureInk[] = [
  'auto',
  'dark',
  'light',
];

export const STUDIO3D_EYE_SHAPES: readonly StudioBotEyeShape[] = [
  'round',
  'oval',
  'slim',
  'happy',
  'visor',
];

export const STUDIO3D_MOUTHS: readonly StudioBotMouthStyle[] = [
  'smile',
  'cat',
  'straight',
  'none',
];

export const STUDIO3D_CHEEKS: readonly StudioBotCheeksStyle[] = [
  'none',
  'whiskers',
  'blush',
  'vents',
];

export const STUDIO3D_NOSES: readonly StudioBotNoseStyle[] = [
  'none',
  'button',
  'triangle',
];

export const STUDIO3D_HATS: readonly StudioBotHat[] = [
  'none',
  'beanie',
  'cap',
  'fedora',
  'crown',
  'antlers',
  'headband',
];

export const STUDIO3D_GLASSES: readonly StudioBotGlasses[] = [
  'none',
  'round',
  'shades',
  'visor',
  'square',
];

export const STUDIO3D_AUDIO: readonly StudioBotAudio[] = [
  'none',
  'headphones',
  'earmuffs',
];

export const STUDIO3D_OUTFITS: readonly StudioBotOutfit[] = [
  'none',
  'scarf',
  'hoodie',
  'suit_tie',
  'collar_tie',
];

export const STUDIO3D_PERSONALITIES: readonly StudioBotPersonality[] = [
  'neutral',
  'playful',
  'focused',
  'calm',
  'energetic',
];

export const STUDIO3D_EMOTIONS: readonly StudioBotEmotion[] = [
  'neutral',
  'happy',
  'curious',
  'working',
  'alert',
  'error',
];

export const STUDIO3D_ACTIONS: readonly StudioBotAction[] = [
  'hop',
  'wave',
  'spin',
  'celebrate',
  'pulse',
  'nudge',
];

export const STUDIO3D_CAMERA_PRESETS: readonly StudioBotCameraPreset[] = [
  'front',
  'threeQuarter',
  'profile',
];

export const STUDIO3D_SWATCHES: readonly { hex: string; name: string }[] = [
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

export const DEFAULT_STUDIO3D_COLOR = '#5f6caf';

const HEX6_RE = /^#([0-9a-fA-F]{6})$/;
const HEX3_RE = /^#([0-9a-fA-F]{3})$/;

export function isValidHexColor(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return HEX6_RE.test(trimmed) || HEX3_RE.test(trimmed);
}

export function normalizeHexColor(raw: unknown, fallback = DEFAULT_STUDIO3D_COLOR): string {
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
  mode: StudioBotFeatureInk = 'auto'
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

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pickEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : fallback;
}

export function createDefaultStudioBot3DConfig(): StudioBot3DConfig {
  return {
    version: 1,
    appendage: 'none',
    material: 'flat',
    color: DEFAULT_STUDIO3D_COLOR,
    featureInk: 'auto',
    eyes: {
      shape: 'oval',
      size: 1,
      spacing: 1,
      tilt: 0,
    },
    face: {
      mouth: 'smile',
      mouthWidth: 1,
      mouthHeight: 0,
      cheeks: 'none',
      nose: 'none',
    },
    accessories: {
      hat: 'none',
      glasses: 'none',
      audio: 'none',
      outfit: 'none',
    },
    personality: 'neutral',
  };
}

export function sanitizeStudioBot3DConfig(
  raw: unknown,
  base: StudioBot3DConfig = createDefaultStudioBot3DConfig()
): StudioBot3DConfig {
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  const rawEyes =
    obj.eyes && typeof obj.eyes === 'object' ? (obj.eyes as Record<string, unknown>) : {};
  const rawFace =
    obj.face && typeof obj.face === 'object' ? (obj.face as Record<string, unknown>) : {};
  const rawAcc =
    obj.accessories && typeof obj.accessories === 'object'
      ? (obj.accessories as Record<string, unknown>)
      : {};

  return {
    version: 1,
    appendage: pickEnum(obj.appendage, STUDIO3D_APPENDAGES, base.appendage),
    material: pickEnum(obj.material, STUDIO3D_MATERIALS, base.material),
    color: normalizeHexColor(obj.color, base.color),
    featureInk: pickEnum(obj.featureInk, STUDIO3D_FEATURE_INKS, base.featureInk),
    eyes: {
      shape: pickEnum(rawEyes.shape, STUDIO3D_EYE_SHAPES, base.eyes.shape),
      size: round2(clamp(rawEyes.size, 0.65, 1.35, base.eyes.size)),
      spacing: round2(clamp(rawEyes.spacing, 0.75, 1.3, base.eyes.spacing)),
      tilt: round2(clamp(rawEyes.tilt, -20, 20, base.eyes.tilt)),
    },
    face: {
      mouth: pickEnum(rawFace.mouth, STUDIO3D_MOUTHS, base.face.mouth),
      mouthWidth: round2(clamp(rawFace.mouthWidth, 0.7, 1.35, base.face.mouthWidth)),
      mouthHeight: round2(clamp(rawFace.mouthHeight, -0.25, 0.25, base.face.mouthHeight)),
      cheeks: pickEnum(rawFace.cheeks, STUDIO3D_CHEEKS, base.face.cheeks),
      nose: pickEnum(rawFace.nose, STUDIO3D_NOSES, base.face.nose),
    },
    accessories: {
      hat: pickEnum(rawAcc.hat, STUDIO3D_HATS, base.accessories.hat),
      glasses: pickEnum(rawAcc.glasses, STUDIO3D_GLASSES, base.accessories.glasses),
      audio: pickEnum(rawAcc.audio, STUDIO3D_AUDIO, base.accessories.audio),
      outfit: pickEnum(rawAcc.outfit, STUDIO3D_OUTFITS, base.accessories.outfit),
    },
    personality: pickEnum(obj.personality, STUDIO3D_PERSONALITIES, base.personality),
  };
}

function fnv1aHash(str: string): number {
  let hash = 2166136261;
  const s = (str || '').toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    hash = Math.imul(hash ^ (s.charCodeAt(i) & 255), 16777619) >>> 0;
  }
  return hash >>> 0;
}

const DEFAULT_DERIVED_MATERIALS: readonly StudioBotMaterial[] = [
  'flat',
  'flat',
  'plastic',
  'plush',
  'jelly',
  'metal',
  'crystal',
];

const DEFAULT_DERIVED_APPENDAGES: readonly StudioBotAppendage[] = [
  'none',
  'none',
  'none',
  'none',
  'soft',
  'antennae',
];

const DEFAULT_DERIVED_HATS: readonly StudioBotHat[] = [
  'none',
  'none',
  'none',
  'beanie',
  'cap',
  'headband',
  'crown',
];

const DEFAULT_DERIVED_GLASSES: readonly StudioBotGlasses[] = [
  'none',
  'none',
  'none',
  'round',
  'shades',
  'visor',
];

const DEFAULT_DERIVED_OUTFITS: readonly StudioBotOutfit[] = [
  'none',
  'none',
  'scarf',
  'hoodie',
  'collar_tie',
];

export function deriveStudioBot3DConfig(id: string): StudioBot3DConfig {
  const h1 = fnv1aHash(id || 'agent');
  const h2 = fnv1aHash(`${id || 'agent'}:face`);
  const h3 = fnv1aHash(`${id || 'agent'}:acc`);

  const swatch = STUDIO3D_SWATCHES[h1 % STUDIO3D_SWATCHES.length] ?? STUDIO3D_SWATCHES[1];
  const material =
    DEFAULT_DERIVED_MATERIALS[Math.floor(h1 / 11) % DEFAULT_DERIVED_MATERIALS.length] ??
    'flat';
  const appendage =
    DEFAULT_DERIVED_APPENDAGES[Math.floor(h1 / 73) % DEFAULT_DERIVED_APPENDAGES.length] ?? 'none';
  const eyeShape =
    h2 % 3 === 0 ? 'oval' : STUDIO3D_EYE_SHAPES[h2 % STUDIO3D_EYE_SHAPES.length] ?? 'oval';
  const mouth =
    STUDIO3D_MOUTHS[Math.floor(h2 / 7) % 3] ?? 'smile'; // prefer visible expressions by default
  const cheeks =
    STUDIO3D_CHEEKS[Math.floor(h2 / 29) % STUDIO3D_CHEEKS.length] ?? 'none';
  const nose =
    h2 % 4 === 0 ? 'button' : 'none';
  const hat = DEFAULT_DERIVED_HATS[h3 % DEFAULT_DERIVED_HATS.length] ?? 'none';
  const glasses =
    eyeShape === 'visor'
      ? 'none'
      : DEFAULT_DERIVED_GLASSES[Math.floor(h3 / 13) % DEFAULT_DERIVED_GLASSES.length] ?? 'none';
  const audio: StudioBotAudio = Math.floor(h3 / 59) % 5 === 0 ? 'headphones' : 'none';
  const outfit =
    DEFAULT_DERIVED_OUTFITS[Math.floor(h3 / 101) % DEFAULT_DERIVED_OUTFITS.length] ?? 'none';
  const personality =
    STUDIO3D_PERSONALITIES[Math.floor(h2 / 97) % STUDIO3D_PERSONALITIES.length] ?? 'neutral';

  return {
    version: 1,
    appendage,
    material,
    color: swatch.hex,
    featureInk: 'auto',
    eyes: {
      shape: eyeShape,
      size: 1,
      spacing: 1,
      tilt: 0,
    },
    face: {
      mouth,
      mouthWidth: 1,
      mouthHeight: 0,
      cheeks,
      nose,
    },
    accessories: {
      hat,
      glasses,
      audio,
      outfit,
    },
    personality,
  };
}

export function serializeStudioBot3DConfig(config: StudioBot3DConfig): string {
  const c = sanitizeStudioBot3DConfig(config);
  return [
    'v1',
    c.appendage,
    c.material,
    c.color,
    c.featureInk,
    `${c.eyes.shape}:${c.eyes.size}:${c.eyes.spacing}:${c.eyes.tilt}`,
    `${c.face.mouth}:${c.face.mouthWidth}:${c.face.mouthHeight}:${c.face.cheeks}:${c.face.nose}`,
    `${c.accessories.hat}:${c.accessories.glasses}:${c.accessories.audio}:${c.accessories.outfit}`,
    c.personality,
  ].join('|');
}

export function randomizeStudioBot3DConfig(
  current?: StudioBot3DConfig
): StudioBot3DConfig {
  const pick = <T,>(items: readonly T[]): T =>
    items[Math.floor(Math.random() * items.length)] ?? items[0];

  const prevKey = current ? serializeStudioBot3DConfig(current) : null;
  let candidate = createDefaultStudioBot3DConfig();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const eyeShape = pick(STUDIO3D_EYE_SHAPES);
    candidate = {
      version: 1,
      appendage: pick(STUDIO3D_APPENDAGES),
      material: pick(STUDIO3D_MATERIALS),
      color: pick(STUDIO3D_SWATCHES).hex,
      featureInk: 'auto',
      eyes: {
        shape: eyeShape,
        size: round2(0.88 + Math.random() * 0.28),
        spacing: round2(0.9 + Math.random() * 0.22),
        tilt: Math.round((Math.random() - 0.5) * 14),
      },
      face: {
        mouth: pick(STUDIO3D_MOUTHS),
        mouthWidth: round2(0.88 + Math.random() * 0.26),
        mouthHeight: round2((Math.random() - 0.5) * 0.14),
        cheeks: pick(STUDIO3D_CHEEKS),
        nose: pick(STUDIO3D_NOSES),
      },
      accessories: {
        hat: Math.random() < 0.45 ? pick(STUDIO3D_HATS) : 'none',
        glasses: eyeShape === 'visor' || Math.random() > 0.35 ? 'none' : pick(STUDIO3D_GLASSES),
        audio: Math.random() < 0.28 ? pick(STUDIO3D_AUDIO) : 'none',
        outfit: Math.random() < 0.4 ? pick(STUDIO3D_OUTFITS) : 'none',
      },
      personality: pick(STUDIO3D_PERSONALITIES),
    };
    if (!prevKey || serializeStudioBot3DConfig(candidate) !== prevKey) {
      break;
    }
  }
  return candidate;
}

export function exportStudioBot3DJson(config: StudioBot3DConfig): string {
  return JSON.stringify(
    {
      schema: 'kite.studio3d.bot',
      ...sanitizeStudioBot3DConfig(config),
    },
    null,
    2
  );
}

export function parseStudioBot3DJson(
  raw: string
): { ok: true; config: StudioBot3DConfig } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Empty JSON payload' };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'Expected a JSON object' };
    }
    const candidate =
      parsed.studio3d && typeof parsed.studio3d === 'object' ? parsed.studio3d : parsed;
    const obj = candidate as Record<string, unknown>;
    const hasRecognizedField =
      'material' in obj ||
      'appendage' in obj ||
      'color' in obj ||
      'eyes' in obj ||
      'face' in obj ||
      'accessories' in obj;
    if (!hasRecognizedField) {
      return { ok: false, error: 'No recognized 3D bot fields found' };
    }
    return {
      ok: true,
      config: sanitizeStudioBot3DConfig(candidate),
    };
  } catch {
    return { ok: false, error: 'Invalid JSON syntax' };
  }
}
