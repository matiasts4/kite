import { VIDEO_FPS } from './config';

export interface SpotCatalogEntry {
  id: string;
  title: string;
  durationInFrames: number;
  durationSec: number;
  fps: number;
  width: number;
  height: number;
  status: 'ready' | 'planned';
  description: string;
}

export const SPOT_01_COLD_OPEN: SpotCatalogEntry = {
  id: 'Spot01ColdOpen',
  title: 'Spot 01 · Cold Open',
  durationInFrames: 360,
  durationSec: 6.0,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Unhurried obsidian breath, Argos mark + Kite Code wordmark, and tagline settle.',
};

export const SPOT_02_THREAD_SHOW: SpotCatalogEntry = {
  id: 'Spot02ThreadShow',
  title: 'Spot 02 · Thread + Real Interactive Show',
  durationInFrames: 1320,
  durationSec: 22.0,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Causal pre-Show code audit into kite_show, live interactive Choice click, Edit, and two-way Blueprint 60% advance.',
};

export const SPOT_03_AGENTIC_BROWSER: SpotCatalogEntry = {
  id: 'Spot03AgenticBrowser',
  title: 'Spot 03 · Agentic Browser QA',
  durationInFrames: 1170,
  durationSec: 19.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Wide RightDock embedded browser (700x760, collapsed cost strip) manipulating Meridian Pay Checkout Studio live.',
};

export const SPOT_04_SUBAGENTS: SpotCatalogEntry = {
  id: 'Spot04Subagents',
  title: 'Spot 04 · Subagents & Isolation',
  durationInFrames: 1230,
  durationSec: 20.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Multi-agent delegation and isolated workspace handoffs inside the uncropped 16:10 bezel.',
};

export const SPOT_05_SWARM_LA_MANADA: SpotCatalogEntry = {
  id: 'Spot05SwarmLaManada',
  title: 'Spot 05 · KiteSwarm La Manada',
  durationInFrames: 1560,
  durationSec: 26.0,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Swarm editorial bridge into live La Manada Pack, Hex Territory, and Orbital Mentions.',
};

export const SPOT_06_ARGOS_VOICE_PACKS: SpotCatalogEntry = {
  id: 'Spot06ArgosVoicePacks',
  title: 'Spot 06 · Argos Voice & Character Packs',
  durationInFrames: 420,
  durationSec: 7.0,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Unhurried 7.0s 3-phase showcase of Listening, Surge Cast, and Character Packs.',
};

export const SPOT_07_AGENTS_CAMPAIGNS: SpotCatalogEntry = {
  id: 'Spot07AgentsCampaigns',
  title: 'Spot 07 · Autonomous Agents & Campaigns',
  durationInFrames: 1290,
  durationSec: 21.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Agents editorial bridge into Project Guardian Release Gate Audit and Inbox approval.',
};

export const DESIGN_SYSTEM_PREVIEW: SpotCatalogEntry = {
  id: 'DesignSystemPreview',
  title: 'Design System Preview · Editorial Stage',
  durationInFrames: 90,
  durationSec: 1.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Contact-sheet comparison of Swarm, Argos Voice, and Agents & Tools cards.',
};

export const SPOTS_ROADMAP: readonly SpotCatalogEntry[] = [
  SPOT_01_COLD_OPEN,
  SPOT_02_THREAD_SHOW,
  SPOT_03_AGENTIC_BROWSER,
  SPOT_04_SUBAGENTS,
  SPOT_05_SWARM_LA_MANADA,
  SPOT_06_ARGOS_VOICE_PACKS,
  SPOT_07_AGENTS_CAMPAIGNS,
  DESIGN_SYSTEM_PREVIEW,
  {
    id: 'Spot08CodeModeDiffs',
    title: 'Spot 08 · Code Mode & Live Diffs',
    durationInFrames: 720,
    durationSec: 12.0,
    fps: VIDEO_FPS,
    width: 1920,
    height: 1080,
    status: 'planned',
    description: 'Code | Thread mode switch into native IDE diffs and terminal.',
  },
  {
    id: 'Spot09UnifiedClosing',
    title: 'Spot 09 · Unified Closing',
    durationInFrames: 480,
    durationSec: 8.0,
    fps: VIDEO_FPS,
    width: 1920,
    height: 1080,
    status: 'planned',
    description: 'Ecosystem summary and final Kite Code emblem lockup.',
  },
] as const;
