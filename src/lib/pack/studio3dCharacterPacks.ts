import { useSyncExternalStore } from 'react';
import type {
  CharacterArchetypeMetaDto,
  CharacterPackCategory,
} from '../ipc/characterPackCatalog';
import type { PackPixelState } from '../packCharacters';
import {
  sanitizeStudioBot3DConfig,
  type PartialStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from '../../components/agent-presence/studio3d/types';
import {
  PACK_PIXEL_PRESET_CHANGE_EVENT,
  PACK_PIXEL_PRESET_STORAGE_KEY,
  readStoredPackPixelPreset,
  writeStoredPackPixelPreset,
} from './packPixelPack';
import {
  clearStudio3DPackOverridesForTests,
  getStudio3DPackArchetypeOverride,
  getStudio3DPackCustomizedCount,
  getStudio3DPackOverrides,
  getStudio3DPackOverridesVersion,
  isStudio3DPackArchetypeCustomized,
  resetStudio3DPackArchetypeOverride,
  resetStudio3DPackOverrides,
  saveStudio3DPackArchetypeOverride,
  subscribeStudio3DPackOverrides,
  useStudio3DPackOverridesVersion,
} from './studio3dPackOverrides';

export {
  clearStudio3DPackOverridesForTests,
  getStudio3DPackArchetypeOverride,
  getStudio3DPackCustomizedCount,
  getStudio3DPackOverrides,
  getStudio3DPackOverridesVersion,
  isStudio3DPackArchetypeCustomized,
  resetStudio3DPackArchetypeOverride,
  resetStudio3DPackOverrides,
  saveStudio3DPackArchetypeOverride,
  subscribeStudio3DPackOverrides,
  useStudio3DPackOverridesVersion,
};

export const STUDIO3D_PACK_ARCHETYPES = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
] as const;

export type Studio3DPackArchetype = (typeof STUDIO3D_PACK_ARCHETYPES)[number];

export interface Studio3DCharacterPackDefinition {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly version: string;
  readonly description: string;
  readonly category: CharacterPackCategory;
  readonly tags: readonly string[];
  readonly builtIn: boolean;
  readonly sizeBytes: number;
  readonly archetypes: Record<Studio3DPackArchetype, CharacterArchetypeMetaDto>;
  readonly bots: Record<Studio3DPackArchetype, StudioBot3DConfig>;
}

export const BUILTIN_STUDIO3D_PACK_ID = 'studio3d' as const;
export const INSTALLED_STUDIO3D_PACKS_STORAGE_KEY = 'kite:installed-studio3d-packs';
export const INSTALLED_STUDIO3D_PACKS_CHANGE_EVENT = 'kite:installed-studio3d-packs-changed';

function bot(spec: PartialStudioBot3DConfig): StudioBot3DConfig {
  return sanitizeStudioBot3DConfig(spec);
}

export const STUDIO3D_BUILT_IN_PACK: Studio3DCharacterPackDefinition = {
  id: BUILTIN_STUDIO3D_PACK_ID,
  name: 'Studio 3D · CLOVER-POD',
  author: 'Kite Studio',
  version: '1.0.0',
  description:
    '7 signature CLOVER-POD 3D bots crafted for Argos & Swarm roles with tactile materials and parametric accessories.',
  category: 'figurines',
  tags: ['studio3d', '3d', 'clover-pod', 'official', 'default'],
  builtIn: true,
  sizeBytes: 3120,
  archetypes: {
    coordinator: {
      label: 'Argos Prime',
      subtitle: 'Periwinkle Matte · Crowned Lead',
      power: { name: 'Studio Pulse', accent: '#5f6caf' },
    },
    alpha: {
      label: 'Forge Lead',
      subtitle: 'Terracotta Vinyl · Studio Audio',
      power: { name: 'Signal Surge', accent: '#e07a64' },
    },
    tracker: {
      label: 'Sky Scout',
      subtitle: 'Sky Cyan · Optical Visor',
      power: { name: 'Vector Dash', accent: '#38bdf8' },
    },
    hunter: {
      label: 'Obsidian Forge',
      subtitle: 'Brushed Obsidian · Deep Focus',
      power: { name: 'Precision Lock', accent: '#64748b' },
    },
    sentinel: {
      label: 'Emerald Aegis',
      subtitle: 'Anodized Alloy · Guard Shades',
      power: { name: 'Aegis Shield', accent: '#34d399' },
    },
    arctic: {
      label: 'Glacier Prism',
      subtitle: 'Pearl Crystal · Cozy Knit',
      power: { name: 'Prism Clarity', accent: '#93c5fd' },
    },
    watcher: {
      label: 'Violet Oracle',
      subtitle: 'Translucent Jelly · Round Optics',
      power: { name: 'Starlight Gaze', accent: '#a78bfa' },
    },
  },
  bots: {
    coordinator: bot({
      material: 'flat',
      color: '#5f6caf',
      appendage: 'none',
      eyes: { shape: 'oval', size: 1.06, spacing: 1.02, tilt: 0 },
      face: { mouth: 'smile', mouthWidth: 1.0, mouthHeight: 0, cheeks: 'none', nose: 'none' },
      accessories: { hat: 'crown', glasses: 'none', audio: 'none', outfit: 'none' },
      personality: 'focused',
    }),
    alpha: bot({
      material: 'plastic',
      color: '#e07a64',
      appendage: 'none',
      eyes: { shape: 'round', size: 1.05, spacing: 1.0, tilt: -2 },
      face: { mouth: 'smile', mouthWidth: 1.06, mouthHeight: 0.02, cheeks: 'none', nose: 'none' },
      accessories: { hat: 'none', glasses: 'none', audio: 'headphones', outfit: 'scarf' },
      personality: 'energetic',
    }),
    tracker: bot({
      material: 'plastic',
      color: '#38bdf8',
      appendage: 'antennae',
      eyes: { shape: 'visor', size: 1.02, spacing: 1.0, tilt: 0 },
      face: { mouth: 'smile', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
      accessories: { hat: 'cap', glasses: 'none', audio: 'none', outfit: 'none' },
      personality: 'playful',
    }),
    hunter: bot({
      material: 'metal',
      color: '#272b36',
      featureInk: 'light',
      appendage: 'pointed',
      eyes: { shape: 'slim', size: 1.0, spacing: 1.04, tilt: -4 },
      face: { mouth: 'straight', mouthWidth: 0.92, mouthHeight: 0, cheeks: 'none', nose: 'none' },
      accessories: { hat: 'none', glasses: 'square', audio: 'none', outfit: 'hoodie' },
      personality: 'focused',
    }),
    sentinel: bot({
      material: 'metal',
      color: '#34d399',
      appendage: 'none',
      eyes: { shape: 'oval', size: 1.0, spacing: 1.0, tilt: 0 },
      face: { mouth: 'straight', mouthWidth: 0.95, mouthHeight: 0, cheeks: 'none', nose: 'none' },
      accessories: { hat: 'headband', glasses: 'shades', audio: 'none', outfit: 'collar_tie' },
      personality: 'calm',
    }),
    arctic: bot({
      material: 'crystal',
      color: '#e8eef5',
      appendage: 'soft',
      eyes: { shape: 'oval', size: 1.04, spacing: 0.98, tilt: 2 },
      face: { mouth: 'smile', mouthWidth: 0.94, mouthHeight: 0, cheeks: 'blush', nose: 'none' },
      accessories: { hat: 'beanie', glasses: 'none', audio: 'none', outfit: 'scarf' },
      personality: 'calm',
    }),
    watcher: bot({
      material: 'jelly',
      color: '#a78bfa',
      appendage: 'none',
      eyes: { shape: 'round', size: 1.08, spacing: 1.02, tilt: 0 },
      face: { mouth: 'cat', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'blush', nose: 'button' },
      accessories: { hat: 'none', glasses: 'round', audio: 'none', outfit: 'none' },
      personality: 'neutral',
    }),
  },
};

export const CURATED_STUDIO3D_MARKETPLACE_PACKS: readonly Studio3DCharacterPackDefinition[] = [
  {
    id: 'studio3d-plush',
    name: 'Plush Crew',
    author: 'Kite Studio',
    version: '1.0.0',
    description:
      '7 cozy short-pile microfiber plush bots dressed in knits, beanies, earmuffs, and warm studio palettes.',
    category: 'pets',
    tags: ['studio3d', '3d', 'plush', 'cozy', 'fleece'],
    builtIn: false,
    sizeBytes: 3180,
    archetypes: {
      coordinator: {
        label: 'Indigo Plush',
        subtitle: 'Velvet Indigo · Knit Crown',
        power: { name: 'Warm Halo', accent: '#5f6caf' },
      },
      alpha: {
        label: 'Honey Bear',
        subtitle: 'Amber Fleece · Cozy Scarf',
        power: { name: 'Amber Hug', accent: '#f59e0b' },
      },
      tracker: {
        label: 'Cloud Puff',
        subtitle: 'Sky Fleece · Ear Muffs',
        power: { name: 'Breeze Dash', accent: '#38bdf8' },
      },
      hunter: {
        label: 'Berry Cub',
        subtitle: 'Rose Fleece · Street Hoodie',
        power: { name: 'Velvet Strike', accent: '#fb7185' },
      },
      sentinel: {
        label: 'Moss Guard',
        subtitle: 'Sage Fleece · Antler Crest',
        power: { name: 'Forest Ward', accent: '#34d399' },
      },
      arctic: {
        label: 'Snow Mochi',
        subtitle: 'Pearl Fleece · Ribbed Beanie',
        power: { name: 'Frost Flurry', accent: '#cbd5e1' },
      },
      watcher: {
        label: 'Lavender Nap',
        subtitle: 'Violet Fleece · Round Specs',
        power: { name: 'Dream Pulse', accent: '#a78bfa' },
      },
    },
    bots: {
      coordinator: bot({
        material: 'plush',
        color: '#5f6caf',
        appendage: 'soft',
        eyes: { shape: 'oval', size: 1.08, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 1.0, mouthHeight: 0, cheeks: 'blush', nose: 'button' },
        accessories: { hat: 'crown', glasses: 'none', audio: 'none', outfit: 'scarf' },
        personality: 'calm',
      }),
      alpha: bot({
        material: 'plush',
        color: '#f59e0b',
        appendage: 'soft',
        eyes: { shape: 'happy', size: 1.05, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 1.08, mouthHeight: 0.02, cheeks: 'blush', nose: 'button' },
        accessories: { hat: 'none', glasses: 'none', audio: 'none', outfit: 'scarf' },
        personality: 'playful',
      }),
      tracker: bot({
        material: 'plush',
        color: '#38bdf8',
        appendage: 'soft',
        eyes: { shape: 'round', size: 1.06, spacing: 0.98, tilt: 2 },
        face: { mouth: 'cat', mouthWidth: 0.98, mouthHeight: 0, cheeks: 'whiskers', nose: 'button' },
        accessories: { hat: 'none', glasses: 'none', audio: 'earmuffs', outfit: 'none' },
        personality: 'energetic',
      }),
      hunter: bot({
        material: 'plush',
        color: '#fb7185',
        appendage: 'pointed',
        eyes: { shape: 'oval', size: 1.02, spacing: 1.02, tilt: -3 },
        face: { mouth: 'smile', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'blush', nose: 'triangle' },
        accessories: { hat: 'none', glasses: 'none', audio: 'none', outfit: 'hoodie' },
        personality: 'focused',
      }),
      sentinel: bot({
        material: 'plush',
        color: '#34d399',
        appendage: 'none',
        eyes: { shape: 'oval', size: 1.0, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.95, mouthHeight: 0, cheeks: 'none', nose: 'button' },
        accessories: { hat: 'antlers', glasses: 'none', audio: 'none', outfit: 'scarf' },
        personality: 'calm',
      }),
      arctic: bot({
        material: 'plush',
        color: '#e8eef5',
        appendage: 'soft',
        eyes: { shape: 'round', size: 1.04, spacing: 0.96, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.92, mouthHeight: 0, cheeks: 'blush', nose: 'none' },
        accessories: { hat: 'beanie', glasses: 'none', audio: 'earmuffs', outfit: 'none' },
        personality: 'calm',
      }),
      watcher: bot({
        material: 'plush',
        color: '#a78bfa',
        appendage: 'soft',
        eyes: { shape: 'oval', size: 1.08, spacing: 1.02, tilt: 0 },
        face: { mouth: 'cat', mouthWidth: 0.94, mouthHeight: 0, cheeks: 'blush', nose: 'none' },
        accessories: { hat: 'none', glasses: 'round', audio: 'none', outfit: 'none' },
        personality: 'neutral',
      }),
    },
  },
  {
    id: 'studio3d-crystal',
    name: 'Crystal Lab',
    author: 'Kite Studio',
    version: '1.0.0',
    description:
      '7 refractive jewel-glass CLOVER-POD specimens with optical iridescence and crisp architectural trims.',
    category: 'fantasy',
    tags: ['studio3d', '3d', 'crystal', 'glass', 'prism'],
    builtIn: false,
    sizeBytes: 3040,
    archetypes: {
      coordinator: {
        label: 'Sapphire Crown',
        subtitle: 'Cobalt Prism · Royal Core',
        power: { name: 'Prism Flare', accent: '#4f6ef7' },
      },
      alpha: {
        label: 'Topaz Spark',
        subtitle: 'Amber Crystal · Winged Crest',
        power: { name: 'Solar Refract', accent: '#f59e0b' },
      },
      tracker: {
        label: 'Aqua Ray',
        subtitle: 'Cyan Crystal · Optical Visor',
        power: { name: 'Photon Sweep', accent: '#06b6d4' },
      },
      hunter: {
        label: 'Ruby Facet',
        subtitle: 'Crimson Prism · Square Optics',
        power: { name: 'Laser Focus', accent: '#fb7185' },
      },
      sentinel: {
        label: 'Jade Monolith',
        subtitle: 'Emerald Glass · Guard Shades',
        power: { name: 'Quartz Barrier', accent: '#10b981' },
      },
      arctic: {
        label: 'Diamond Frost',
        subtitle: 'Clear Quartz · Crown Halo',
        power: { name: 'Zero Glint', accent: '#dbeafe' },
      },
      watcher: {
        label: 'Amethyst Lens',
        subtitle: 'Violet Prism · Round Specs',
        power: { name: 'Astral Beam', accent: '#8b5cf6' },
      },
    },
    bots: {
      coordinator: bot({
        material: 'crystal',
        color: '#4f6ef7',
        appendage: 'kite_wings',
        eyes: { shape: 'oval', size: 1.04, spacing: 1.02, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'crown', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'focused',
      }),
      alpha: bot({
        material: 'crystal',
        color: '#f59e0b',
        appendage: 'kite_wings',
        eyes: { shape: 'round', size: 1.05, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 1.04, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'headband', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'energetic',
      }),
      tracker: bot({
        material: 'crystal',
        color: '#06b6d4',
        appendage: 'antennae',
        eyes: { shape: 'visor', size: 1.04, spacing: 1.0, tilt: 0 },
        face: { mouth: 'straight', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'playful',
      }),
      hunter: bot({
        material: 'crystal',
        color: '#fb7185',
        appendage: 'pointed',
        eyes: { shape: 'slim', size: 1.02, spacing: 1.04, tilt: -3 },
        face: { mouth: 'straight', mouthWidth: 0.92, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'square', audio: 'none', outfit: 'none' },
        personality: 'focused',
      }),
      sentinel: bot({
        material: 'crystal',
        color: '#10b981',
        appendage: 'none',
        eyes: { shape: 'oval', size: 1.0, spacing: 1.0, tilt: 0 },
        face: { mouth: 'none', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'shades', audio: 'none', outfit: 'collar_tie' },
        personality: 'calm',
      }),
      arctic: bot({
        material: 'crystal',
        color: '#dbeafe',
        appendage: 'none',
        eyes: { shape: 'oval', size: 1.05, spacing: 0.98, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'headband', glasses: 'none', audio: 'none', outfit: 'scarf' },
        personality: 'calm',
      }),
      watcher: bot({
        material: 'crystal',
        color: '#8b5cf6',
        appendage: 'none',
        eyes: { shape: 'round', size: 1.08, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.92, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'round', audio: 'none', outfit: 'none' },
        personality: 'neutral',
      }),
    },
  },
  {
    id: 'studio3d-chrome',
    name: 'Chrome Mecha',
    author: 'Kite Studio',
    version: '1.0.0',
    description:
      '7 brushed titanium & liquid-chrome studio units equipped with visors, studio headsets, and antennae.',
    category: 'scifi',
    tags: ['studio3d', '3d', 'metal', 'chrome', 'mecha', 'scifi'],
    builtIn: false,
    sizeBytes: 3150,
    archetypes: {
      coordinator: {
        label: 'Titan Prime',
        subtitle: 'Indigo Alloy · Command Headset',
        power: { name: 'Overdrive Sync', accent: '#5f6caf' },
      },
      alpha: {
        label: 'Amber Unit',
        subtitle: 'Gold Titanium · Wing Frame',
        power: { name: 'Kinetic Boost', accent: '#f59e0b' },
      },
      tracker: {
        label: 'Telemetry Drone',
        subtitle: 'Cobalt Chrome · Sensor Antennae',
        power: { name: 'Radar Lock', accent: '#38bdf8' },
      },
      hunter: {
        label: 'Stealth Core',
        subtitle: 'Graphite Alloy · Tactical Visor',
        power: { name: 'Zero Latency', accent: '#475569' },
      },
      sentinel: {
        label: 'Cipher Guard',
        subtitle: 'Emerald Chrome · Shield Specs',
        power: { name: 'Firewall Pulse', accent: '#10b981' },
      },
      arctic: {
        label: 'Silver Node',
        subtitle: 'Brushed Silver · Studio Headphones',
        power: { name: 'Cryo Clock', accent: '#e2e8f0' },
      },
      watcher: {
        label: 'Nebula Relay',
        subtitle: 'Violet Titanium · Optical Shades',
        power: { name: 'Deep Scan', accent: '#a78bfa' },
      },
    },
    bots: {
      coordinator: bot({
        material: 'metal',
        color: '#5f6caf',
        appendage: 'antennae',
        eyes: { shape: 'visor', size: 1.06, spacing: 1.0, tilt: 0 },
        face: { mouth: 'straight', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'none', glasses: 'none', audio: 'headphones', outfit: 'collar_tie' },
        personality: 'focused',
      }),
      alpha: bot({
        material: 'metal',
        color: '#f59e0b',
        appendage: 'kite_wings',
        eyes: { shape: 'oval', size: 1.04, spacing: 1.0, tilt: -2 },
        face: { mouth: 'smile', mouthWidth: 1.02, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'headband', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'energetic',
      }),
      tracker: bot({
        material: 'metal',
        color: '#38bdf8',
        appendage: 'antennae',
        eyes: { shape: 'visor', size: 1.0, spacing: 1.0, tilt: 0 },
        face: { mouth: 'none', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'cap', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'playful',
      }),
      hunter: bot({
        material: 'metal',
        color: '#272b36',
        featureInk: 'light',
        appendage: 'pointed',
        eyes: { shape: 'visor', size: 1.02, spacing: 1.0, tilt: 0 },
        face: { mouth: 'straight', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'none', glasses: 'visor', audio: 'none', outfit: 'suit_tie' },
        personality: 'focused',
      }),
      sentinel: bot({
        material: 'metal',
        color: '#10b981',
        appendage: 'none',
        eyes: { shape: 'slim', size: 1.0, spacing: 1.04, tilt: 0 },
        face: { mouth: 'straight', mouthWidth: 0.92, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'none', glasses: 'square', audio: 'headphones', outfit: 'none' },
        personality: 'calm',
      }),
      arctic: bot({
        material: 'metal',
        color: '#e2e8f0',
        appendage: 'none',
        eyes: { shape: 'oval', size: 1.02, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.94, mouthHeight: 0, cheeks: 'vents', nose: 'none' },
        accessories: { hat: 'none', glasses: 'none', audio: 'headphones', outfit: 'none' },
        personality: 'calm',
      }),
      watcher: bot({
        material: 'metal',
        color: '#a78bfa',
        appendage: 'antennae',
        eyes: { shape: 'round', size: 1.04, spacing: 1.0, tilt: 0 },
        face: { mouth: 'straight', mouthWidth: 0.9, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'fedora', glasses: 'shades', audio: 'none', outfit: 'none' },
        personality: 'neutral',
      }),
    },
  },
  {
    id: 'studio3d-jelly',
    name: 'Jelly Squad',
    author: 'Kite Studio',
    version: '1.0.0',
    description:
      '7 bouncy translucent gummy CLOVER-POD bots with buoyant internal air bubbles and playful expressions.',
    category: 'monsters',
    tags: ['studio3d', '3d', 'jelly', 'gummy', 'translucent'],
    builtIn: false,
    sizeBytes: 3090,
    archetypes: {
      coordinator: {
        label: 'Blueberry Pop',
        subtitle: 'Indigo Jelly · Royal Glaze',
        power: { name: 'Bounce Wave', accent: '#6366f1' },
      },
      alpha: {
        label: 'Tangerine Fizz',
        subtitle: 'Citrus Jelly · Sunny Grin',
        power: { name: 'Citrus Burst', accent: '#fb923c' },
      },
      tracker: {
        label: 'Soda Splash',
        subtitle: 'Sky Jelly · Sport Cap',
        power: { name: 'Bubble Zip', accent: '#38bdf8' },
      },
      hunter: {
        label: 'Cherry Drop',
        subtitle: 'Rose Jelly · Street Hoodie',
        power: { name: 'Sugar Rush', accent: '#f43f5e' },
      },
      sentinel: {
        label: 'Lime Shield',
        subtitle: 'Mint Jelly · Cool Shades',
        power: { name: 'Gelatin Guard', accent: '#34d399' },
      },
      arctic: {
        label: 'Lychee Mist',
        subtitle: 'Ice Jelly · Knit Beanie',
        power: { name: 'Chill Pop', accent: '#93c5fd' },
      },
      watcher: {
        label: 'Grape Glow',
        subtitle: 'Violet Jelly · Cat Smile',
        power: { name: 'Lumen Bubble', accent: '#c084fc' },
      },
    },
    bots: {
      coordinator: bot({
        material: 'jelly',
        color: '#6366f1',
        appendage: 'soft',
        eyes: { shape: 'oval', size: 1.08, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 1.04, mouthHeight: 0.02, cheeks: 'blush', nose: 'none' },
        accessories: { hat: 'crown', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'playful',
      }),
      alpha: bot({
        material: 'jelly',
        color: '#fb923c',
        appendage: 'soft',
        eyes: { shape: 'happy', size: 1.06, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 1.1, mouthHeight: 0.03, cheeks: 'blush', nose: 'none' },
        accessories: { hat: 'headband', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'energetic',
      }),
      tracker: bot({
        material: 'jelly',
        color: '#38bdf8',
        appendage: 'none',
        eyes: { shape: 'round', size: 1.08, spacing: 0.98, tilt: 2 },
        face: { mouth: 'cat', mouthWidth: 1.0, mouthHeight: 0, cheeks: 'blush', nose: 'button' },
        accessories: { hat: 'cap', glasses: 'none', audio: 'none', outfit: 'none' },
        personality: 'playful',
      }),
      hunter: bot({
        material: 'jelly',
        color: '#f43f5e',
        appendage: 'pointed',
        eyes: { shape: 'oval', size: 1.04, spacing: 1.02, tilt: -3 },
        face: { mouth: 'smile', mouthWidth: 1.0, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'none', audio: 'none', outfit: 'hoodie' },
        personality: 'energetic',
      }),
      sentinel: bot({
        material: 'jelly',
        color: '#34d399',
        appendage: 'none',
        eyes: { shape: 'oval', size: 1.02, spacing: 1.0, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.98, mouthHeight: 0, cheeks: 'none', nose: 'none' },
        accessories: { hat: 'none', glasses: 'shades', audio: 'none', outfit: 'none' },
        personality: 'calm',
      }),
      arctic: bot({
        material: 'jelly',
        color: '#bae6fd',
        appendage: 'soft',
        eyes: { shape: 'round', size: 1.05, spacing: 0.98, tilt: 0 },
        face: { mouth: 'smile', mouthWidth: 0.96, mouthHeight: 0, cheeks: 'blush', nose: 'none' },
        accessories: { hat: 'beanie', glasses: 'none', audio: 'none', outfit: 'scarf' },
        personality: 'calm',
      }),
      watcher: bot({
        material: 'jelly',
        color: '#c084fc',
        appendage: 'none',
        eyes: { shape: 'round', size: 1.1, spacing: 1.02, tilt: 0 },
        face: { mouth: 'cat', mouthWidth: 0.98, mouthHeight: 0, cheeks: 'blush', nose: 'button' },
        accessories: { hat: 'none', glasses: 'round', audio: 'none', outfit: 'none' },
        personality: 'playful',
      }),
    },
  },
];

const ALL_STUDIO3D_PACKS: readonly Studio3DCharacterPackDefinition[] = [
  STUDIO3D_BUILT_IN_PACK,
  ...CURATED_STUDIO3D_MARKETPLACE_PACKS,
];

const PACKS_BY_ID = new Map<string, Studio3DCharacterPackDefinition>(
  ALL_STUDIO3D_PACKS.map((pack) => [pack.id, pack])
);

const CURATED_IDS = new Set<string>(CURATED_STUDIO3D_MARKETPLACE_PACKS.map((p) => p.id));

const listeners = new Set<() => void>();
let cachedInstalledIds: readonly string[] = [];
let cachedInstalledPacks: readonly Studio3DCharacterPackDefinition[] = [];
let initializedFromStorage = false;

function readIdsFromStorage(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(INSTALLED_STUDIO3D_PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && CURATED_IDS.has(item) && !unique.includes(item)) {
        unique.push(item);
      }
    }
    return unique;
  } catch {
    return [];
  }
}

function syncSnapshots(ids: string[]): void {
  cachedInstalledIds = ids;
  cachedInstalledPacks = ids
    .map((id) => PACKS_BY_ID.get(id))
    .filter((p): p is Studio3DCharacterPackDefinition => Boolean(p));
}

function ensureInitialized(): void {
  if (initializedFromStorage) return;
  initializedFromStorage = true;
  syncSnapshots(readIdsFromStorage());
}

function emitInstalledChange(): void {
  for (const listener of listeners) {
    listener();
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent<readonly string[]>(INSTALLED_STUDIO3D_PACKS_CHANGE_EVENT, {
          detail: cachedInstalledIds,
        })
      );
    } catch {
      // Safe ignore in restricted runtimes
    }
  }
}

function persistInstalledIds(ids: string[]): void {
  syncSnapshots(ids);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(INSTALLED_STUDIO3D_PACKS_STORAGE_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage quota errors
    }
  }
  emitInstalledChange();
}

export function getAllStudio3DCharacterPacks(): readonly Studio3DCharacterPackDefinition[] {
  return ALL_STUDIO3D_PACKS;
}

export function getStudio3DCharacterPackById(
  id: string
): Studio3DCharacterPackDefinition | null {
  return PACKS_BY_ID.get(id) ?? null;
}

export function isStudio3DCharacterPack(id: string): boolean {
  return PACKS_BY_ID.has(id);
}

export function getInstalledStudio3DPackIds(): readonly string[] {
  ensureInitialized();
  return cachedInstalledIds;
}

export function getInstalledStudio3DPacksSnapshot(): readonly Studio3DCharacterPackDefinition[] {
  ensureInitialized();
  return cachedInstalledPacks;
}

export function isStudio3DPackInstalled(id: string): boolean {
  if (id === BUILTIN_STUDIO3D_PACK_ID) return true;
  ensureInitialized();
  return cachedInstalledIds.includes(id);
}

export function installStudio3DPack(id: string): boolean {
  if (!CURATED_IDS.has(id)) return false;
  ensureInitialized();
  if (cachedInstalledIds.includes(id)) return true;
  persistInstalledIds([...cachedInstalledIds, id]);
  return true;
}

export function uninstallStudio3DPack(id: string): boolean {
  if (!CURATED_IDS.has(id)) return false;
  ensureInitialized();
  if (!cachedInstalledIds.includes(id)) return false;
  persistInstalledIds(cachedInstalledIds.filter((item) => item !== id));
  if (typeof window !== 'undefined') {
    const active = readStoredPackPixelPreset();
    if (active === id) {
      writeStoredPackPixelPreset(BUILTIN_STUDIO3D_PACK_ID);
    } else if (window.localStorage.getItem(PACK_PIXEL_PRESET_STORAGE_KEY) === id) {
      window.localStorage.setItem(PACK_PIXEL_PRESET_STORAGE_KEY, BUILTIN_STUDIO3D_PACK_ID);
      window.dispatchEvent(
        new CustomEvent(PACK_PIXEL_PRESET_CHANGE_EVENT, { detail: BUILTIN_STUDIO3D_PACK_ID })
      );
    }
  }
  return true;
}

export function subscribeInstalledStudio3DPacks(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === INSTALLED_STUDIO3D_PACKS_STORAGE_KEY) {
      syncSnapshots(readIdsFromStorage());
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useInstalledStudio3DPacks(): readonly Studio3DCharacterPackDefinition[] {
  return useSyncExternalStore(
    subscribeInstalledStudio3DPacks,
    getInstalledStudio3DPacksSnapshot,
    getInstalledStudio3DPacksSnapshot
  );
}

export function getStudio3DPackBaseBot(
  presetId: string,
  archetype: Studio3DPackArchetype
): StudioBot3DConfig | null {
  const pack = PACKS_BY_ID.get(presetId);
  if (!pack) return null;
  return pack.bots[archetype] ?? pack.bots.coordinator;
}

export function resolveStudio3DPackBot(
  presetId: string,
  archetype: Studio3DPackArchetype
): StudioBot3DConfig | null {
  const pack = PACKS_BY_ID.get(presetId);
  if (!pack) return null;
  const override = getStudio3DPackArchetypeOverride(presetId, archetype);
  return override ?? pack.bots[archetype] ?? pack.bots.coordinator;
}

export function mapPackPixelStateToStudioEmotion(state: PackPixelState): StudioBotEmotion {
  switch (state) {
    case 'working':
      return 'working';
    case 'needs_you':
      return 'alert';
    case 'issue':
      return 'error';
    case 'done':
      return 'happy';
    case 'waiting':
    case 'retired':
    default:
      return 'neutral';
  }
}

export function clearInstalledStudio3DPacksForTests(): void {
  initializedFromStorage = false;
  syncSnapshots([]);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(INSTALLED_STUDIO3D_PACKS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  emitInstalledChange();
}
