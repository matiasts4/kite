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
  durationInFrames: 270,
  durationSec: 4.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Linear architectural drafting lines, updated Royal Cobalt Kite mark origami reveal, and crisp headline lockup.',
};

/** Archived from v13 (removed from v14 master timeline per builder feedback). */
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
  durationInFrames: 630,
  durationSec: 10.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Fresh v0.1.157 RightDock embedded browser manipulating Meridian Pay Checkout Studio live with directed push-in.',
};

export const SPOT_04_SUBAGENTS: SpotCatalogEntry = {
  id: 'Spot04Subagents',
  title: 'Spot 04 · Subagents & Isolation',
  durationInFrames: 630,
  durationSec: 10.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Fresh v0.1.157 multi-agent parallel delegation with two-stage sidebar-to-inspector spatial pan.',
};

export const SPOT_05_SWARM_LA_MANADA: SpotCatalogEntry = {
  id: 'Spot05SwarmLaManada',
  title: 'Spot 05 · KiteSwarm La Manada',
  durationInFrames: 750,
  durationSec: 12.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Linear 2.5D mission-titled 60fps Studio 3D topology bridge into fresh v0.1.157 La Manada capture.',
};

export const SPOT_06_ARGOS_VOICE_PACKS: SpotCatalogEntry = {
  id: 'Spot06ArgosVoicePacks',
  title: 'Spot 06 · Argos Voice & Living Cast',
  durationInFrames: 390,
  durationSec: 6.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Real frosted VoiceTeleprompterDock & multi-harmonic ribbon transitioning into 60fps Studio 3D & PixelFX cast.',
};

export const SPOT_07_AGENTS_CAMPAIGNS: SpotCatalogEntry = {
  id: 'Spot07AgentsCampaigns',
  title: 'Spot 07 · Autonomous Agents & Campaigns',
  durationInFrames: 630,
  durationSec: 10.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description: 'Linear depth autonomy & kite-ctx bridge into fresh v0.1.157 Project Guardian release gate capture.',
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

export const SPOT_08_KITE_MOBILE: SpotCatalogEntry = {
  id: 'Spot08KiteMobile',
  title: 'Spot 08 · Kite Mobile V2',
  durationInFrames: 510,
  durationSec: 8.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Kite Mobile v0.7.3 Liquid Glass V2-A synced live with Desktop & VPS, ApprovalHeroCard tap, and 60fps Studio 3D reaction.',
};

export const SPOT_09_CODE_MODE_DIFFS: SpotCatalogEntry = {
  id: 'Spot09CodeModeDiffs',
  title: 'Spot 09 · Unified Workbench & Diffs',
  durationInFrames: 630,
  durationSec: 10.5,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Linear 2.5D Workbench & Splits bridge dissolving into fresh v0.1.157 split terminal + diffs capture.',
};

export const SPOT_10_UNIFIED_CLOSING: SpotCatalogEntry = {
  id: 'Spot10UnifiedClosing',
  title: 'Spot 10 · Unified Closing',
  durationInFrames: 480,
  durationSec: 8.0,
  fps: VIDEO_FPS,
  width: 1920,
  height: 1080,
  status: 'ready',
  description:
    'Linear 16-mark ecosystem matrix, hybrid 60fps Studio 3D + Anime/PixelFX cast, and standalone Kite Code closing lockup.',
};

export const SPOTS_ROADMAP: readonly SpotCatalogEntry[] = [
  SPOT_01_COLD_OPEN,
  SPOT_04_SUBAGENTS,
  SPOT_05_SWARM_LA_MANADA,
  SPOT_03_AGENTIC_BROWSER,
  SPOT_06_ARGOS_VOICE_PACKS,
  SPOT_07_AGENTS_CAMPAIGNS,
  SPOT_09_CODE_MODE_DIFFS,
  SPOT_08_KITE_MOBILE,
  SPOT_10_UNIFIED_CLOSING,
  DESIGN_SYSTEM_PREVIEW,
] as const;
