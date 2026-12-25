/**
 * Kite Code Short Promo Teaser 01 (v6) — Single Source of Truth (`1080f = 18.000s @ 60fps`).
 *
 * Strictly locked to 120.00 BPM (9 exact bars) with a musical decelerating cadence:
 *   - Gear 1 (Bars 1–2, `0..240f`): Electric kinetic hook + 3 Hero Studio 3D Material Reveals
 *   - Gear 2 (Bars 3–8, `240..900f`): Decelerates into 100% real-product flagship feature beats
 *     (`60f` Routing Hub -> `90f` Diffs & Commit -> `90f` Argos Voice Teleprompter -> `90f` Swarm
 *     Mission Lanes -> `90f` RightDock Browser Annotator -> `150f` Kite Mobile V2-A Liquid Glass
 *     -> `90f` Real-Product Exploded Bento)
 *   - Gear 3 (Bar 9, `900..1080f`): `45f` 35-Figure Hybrid 3D+PixelFX Wave -> `15f` breath -> `2.00s` Finale
 *
 * Strictly additive — never touches `KiteTrailer`, `config.ts`, or `Spot01..10`.
 */
export const TEASER_01_ID = 'KiteTeaser01';
export const TEASER_01_FPS = 60;
export const TEASER_01_WIDTH = 1920;
export const TEASER_01_HEIGHT = 1080;
export const TEASER_01_DURATION_FRAMES = 1080; // Exact 9 bars @ 120.00 BPM (18.000s)
export const TEASER_01_BPM = 120;

export const TEASER_PALETTE = {
  obsidian: '#090a0c',
  pitch: '#050608',
  obsidianSurface: '#111318',
  obsidianElevated: '#171a21',
  obsidianLine: 'rgba(255, 255, 255, 0.12)',
  paper: '#f4f3ef',
  paperSurface: '#e9e7e0',
  paperCard: '#ffffff',
  paperLine: 'rgba(11, 12, 15, 0.12)',
  inkLight: '#fafafa',
  inkDark: '#0b0c0f',
  mutedOnDark: '#9aa0aa',
  mutedOnLight: '#5a5d64',
  brandBlue: '#2563EB',
  brandLight: '#3B82F6',
  brandBright: '#4F90FF',
  brandDeep: '#1D4ED8',
  emerald: '#22c55e',
  crimson: '#ef4444',
  amber: '#f59e0b',
} as const;

/** Exact 120.00 BPM frame boundaries with decelerating Gear 1 -> Gear 2 -> Gear 3 cadence. */
export const TEASER_CUTS = {
  // Bar 1 (`0..120f`, 0.00–2.00s): Electric kinetic opener + dynamic Kite launch
  draftingStart: 0,         // 15f: Drafting blueprint + Kite mark ignition
  keycapsStart: 15,         // 15f: Opposing horizontal crossing keycap rows around Kite mark
  cliLaunchStart: 30,       // 15f: Kite mark banks & launches diagonally up-right + `$ kite swarm --run` sweep
  logoSweepStart: 45,       // 15f: 3D tilted sweeping 14-logo matrix
  threadFlyStart: 60,       // 30f: Polished 3D diagonal flying Thread card + opposing worktree pill
  modeCrossStart: 90,       // 30f: Crossing `Code` <-> `Thread` pills + Studio 3D Argos Prime & PixelFX Astro Bot
  act1End: 120,

  // Bar 2 (`120..240f`, 2.00–4.00s): Studio 3D Flagship Material Specialists + `Any model.`
  heroArchitectStart: 120,  // 30f: Studio 3D Plush Fleece (`Indigo Plush` · Architect)
  heroSecurityStart: 150,   // 30f: Studio 3D Brushed Chrome (`Cipher Guard` · Security)
  heroBuilderStart: 180,    // 30f: Studio 3D Bubbly Jelly (`Tangerine Fizz` · Builder)
  anyModelStart: 210,       // 30f: `Any model.` dual opposing high-speed logo rails
  act2End: 240,

  // Bars 3–8 (`240..900f`, 4.00–15.00s): Decelerated Flagship Real-Product Showcase
  routingHubStart: 240,     // 60f (1.00s): Bare Kite mark flies into center, routes 7 agents -> 7 outputs, banks out right
  spotAndShipStart: 300,    // 90f (1.50s): `Spot & ship.` DiffCodeViewer + real DiffsCommitBar + Studio 3D bots + click @ 362f
  commitClickFrame: 362,
  voiceFlyStart: 390,       // 90f (1.50s): `Just say it.` Real VoiceTeleprompterDock + VoiceCallBar + VoiceWaveRibbon + PixelFX Argos
  swarmLanesStart: 480,     // 90f (1.50s): `Your swarm.` 4 mission-titled worktree cards with Studio 3D bots + 7 original Pixel packs
  browserDragStart: 570,    // 90f (1.50s): `Built-in browser.` Real RightDock BrowserTabBar/Toolbar/Annotator + grab @ 600f + PixelFX Astro Bot
  browserClickFrame: 600,
  mobileSyncStart: 660,     // 150f (2.50s): HERO SPOTLIGHT `Desktop & Mobile.` Kite Mobile v0.7.3 Liquid Glass V2-A + Desktop sync + Studio 3D
  mobileRowTapFrame: 702,   // local 42: Tap `Review` on ApprovalHeroCard -> native `slide_from_right` into Thread Detail
  mobileApproveFrame: 762,  // local 102: Tap `✓ Allow` in ApprovalCard -> resolves Phone & Desktop simultaneously
  bentoStart: 810,          // 90f (1.50s): `All in one.` Real-product 4-corner Exploded Bento (zero generic/skeleton placeholders)
  act3End: 900,

  // Climax Wave + Breath (`900..960f`, 15.00–16.00s)
  hybridWaveStart: 900,     // 45f (0.75s): 35-Figure Living Hybrid Wave (alternating Studio 3D collections & Original PixelFX packs)
  breathStart: 945,         // 15f (0.25s): Crisp obsidian breath before finale impact

  // Bar 9 (`960..1080f`, 16.00–18.00s): Tight 2.00s Kite Flight Finale
  boomStart: 960,           // 16.00s: Resolve chord + Bare Kite mark swoops cleanly in from top-left
  typeStart: 964,           // "Kite Code" (9 chars x 2.5f -> completes ~986f)
  typeCharStep: 2.5,
  curtainStart: 984,        // `Desktop & Mobile` + platform glyphs + staggered 7-hero Hybrid Curtain Call (5 Studio 3D + 2 PixelFX)
  fadeOutStart: 1064,       // Clean 16f fade to pitch obsidian
  end: 1080,
} as const;

export const TEASER_BRAND_TEXT = 'Kite Code';

export type CharacterArchetype =
  | 'coordinator'
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'arctic'
  | 'watcher';

export type Studio3DPackId =
  | 'studio3d'
  | 'studio3d-plush'
  | 'studio3d-crystal'
  | 'studio3d-chrome'
  | 'studio3d-jelly';

export type Studio3DEmotion = 'working' | 'happy' | 'alert' | 'error';

export type TeaserPixelPackId = 'anime' | 'bots' | 'spirits' | 'pack' | 'kittens' | 'owls';
export type OriginalPixelPackId = TeaserPixelPackId;
export type PixelHeroState = 'working' | 'waiting' | 'needs_you' | 'done' | 'issue' | 'special';
export type PixelAuraPhase = 'idle' | 'active' | 'surge' | 'alert';

export type StandalonePixelFxId =
  | 'argos-listening'
  | 'argos-speaking'
  | 'argos-thinking'
  | 'pack-working'
  | 'pack-alert'
  | 'pack-complete'
  | 'pack-glitch'
  | 'pack-warp'
  | 'pack-idle';

export const STANDALONE_PIXELFX_META: Record<StandalonePixelFxId, { frames: number; fps: number }> = {
  'argos-listening': { frames: 18, fps: 15 },
  'argos-speaking': { frames: 12, fps: 15 },
  'argos-thinking': { frames: 18, fps: 15 },
  'pack-working': { frames: 18, fps: 15 },
  'pack-alert': { frames: 16, fps: 15 },
  'pack-complete': { frames: 16, fps: 15 },
  'pack-glitch': { frames: 16, fps: 15 },
  'pack-warp': { frames: 16, fps: 15 },
  'pack-idle': { frames: 16, fps: 10 },
};

export type TeaserActorSpec =
  | {
      kind: 'studio3d';
      packId: Studio3DPackId;
      archetype: CharacterArchetype;
      emotion?: Studio3DEmotion;
      tier?: 'hero' | 'wave';
    }
  | {
      kind: 'pixel';
      packId: OriginalPixelPackId;
      archetype: CharacterArchetype;
      state: PixelHeroState;
      aura?: PixelAuraPhase | null;
      pixelFx?: StandalonePixelFxId | null;
    };

export function studio3dHeroSheetPath(
  packId: Studio3DPackId,
  archetype: CharacterArchetype,
  emotion: Studio3DEmotion = 'working',
): string {
  return `brand/studio3d/hero/${packId}-${archetype}-${emotion}.png`;
}

export function studio3dWaveSheetPath(
  packId: Studio3DPackId,
  archetype: CharacterArchetype,
): string {
  return `brand/studio3d/wave/${packId}-${archetype}.png`;
}

export function pixelPackSpritePath(
  packId: OriginalPixelPackId,
  archetype: CharacterArchetype,
  state: PixelHeroState,
): string {
  return `brand/pixel-packs/${packId}/sprites/${archetype}-${state}.png`;
}

export function pixelPackAuraPaths(
  packId: Exclude<OriginalPixelPackId, 'pack'>,
  archetype: CharacterArchetype,
  phase: PixelAuraPhase,
): { back: string; front: string } {
  return {
    back: `brand/pixel-packs/${packId}/auras/${archetype}-${phase}-back.png`,
    front: `brand/pixel-packs/${packId}/auras/${archetype}-${phase}-front.png`,
  };
}

export function standalonePixelFxPaths(fxId: StandalonePixelFxId): { back: string; front: string } {
  return {
    back: `brand/pixelfx/${fxId}-back.png`,
    front: `brand/pixelfx/${fxId}-front.png`,
  };
}

export function pixelSpriteFrameCount(state: PixelHeroState): number {
  return state === 'special' ? 12 : 8;
}

/**
 * Bar 2 Specialist Material Showcases (3 x 30f):
 * Hero native-60fps Studio 3D close-ups demonstrating 3 distinct high-craft finishes & silhouettes
 * (Plush Fleece Honey Bear, Liquid Chrome Silver Node, Jewel Crystal Amethyst Lens — zero duplicate crowns).
 */
export const TEASER_SPECIALIST_ROLES = [
  {
    key: 'architect',
    label: 'Architect',
    subtitle: 'Studio 3D · Plush Fleece',
    packId: 'studio3d-plush' as Studio3DPackId,
    archetype: 'alpha' as CharacterArchetype,
    emotion: 'happy' as Studio3DEmotion,
    polar: 'light' as const,
    direction: 1 as const,
  },
  {
    key: 'security',
    label: 'Security',
    subtitle: 'Studio 3D · Liquid Chrome',
    packId: 'studio3d-chrome' as Studio3DPackId,
    archetype: 'arctic' as CharacterArchetype,
    emotion: 'working' as Studio3DEmotion,
    polar: 'dark' as const,
    direction: -1 as const,
  },
  {
    key: 'builder',
    label: 'Builder',
    subtitle: 'Studio 3D · Jewel Crystal',
    packId: 'studio3d-crystal' as Studio3DPackId,
    archetype: 'watcher' as CharacterArchetype,
    emotion: 'working' as Studio3DEmotion,
    polar: 'light' as const,
    direction: 1 as const,
  },
] as const;

/** Bottom marching parade inside `Your swarm.` showcasing Anime Legends + Astro Bots + Cozy Spirits in action. */
export const TEASER_SWARM_PARADE: readonly Extract<TeaserActorSpec, { kind: 'pixel' }>[] = [
  { kind: 'pixel', packId: 'anime', archetype: 'coordinator', state: 'special', aura: 'surge' },
  { kind: 'pixel', packId: 'bots', archetype: 'coordinator', state: 'special', aura: 'active' },
  { kind: 'pixel', packId: 'anime', archetype: 'alpha', state: 'special', aura: 'active' },
  { kind: 'pixel', packId: 'spirits', archetype: 'coordinator', state: 'special', aura: 'active' },
  { kind: 'pixel', packId: 'anime', archetype: 'tracker', state: 'special', aura: 'surge' },
  { kind: 'pixel', packId: 'anime', archetype: 'sentinel', state: 'special', aura: 'active' },
  { kind: 'pixel', packId: 'anime', archetype: 'arctic', state: 'special', aura: 'surge' },
] as const;

/**
 * 45-Figure Full-Bleed Living Mixed Ecosystem Wave (`900..945f`, 5 rows x 9 cols):
 * Organically intermixes native-60fps Studio 3D flagship designs, Anime Legends, Astro Bots, and
 * Cozy Spirits INSIDE EVERY SINGLE ROW across the full 1920px frame edge-to-edge (zero lateral gaps,
 * zero segregated 3D-only / 2D-only bands).
 */
export const TEASER_HYBRID_WAVE_ROWS: readonly (readonly TeaserActorSpec[])[] = [
  // Row 0 (->): 9 intermixed actors full-bleed
  [
    { kind: 'pixel', packId: 'bots', archetype: 'alpha', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d', archetype: 'coordinator', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'arctic', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'alpha', tier: 'wave' },
    { kind: 'pixel', packId: 'bots', archetype: 'coordinator', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'hunter', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'coordinator', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-crystal', archetype: 'arctic', tier: 'wave' },
    { kind: 'pixel', packId: 'spirits', archetype: 'coordinator', state: 'special', aura: 'active' },
  ],
  // Row 1 (<-): 9 intermixed actors full-bleed
  [
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'hunter', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'alpha', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d-chrome', archetype: 'arctic', tier: 'wave' },
    { kind: 'pixel', packId: 'spirits', archetype: 'coordinator', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'tracker', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'sentinel', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'coordinator', tier: 'wave' },
    { kind: 'pixel', packId: 'bots', archetype: 'sentinel', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d', archetype: 'alpha', tier: 'wave' },
  ],
  // Row 2 (->): Hero Center Row — 9 intermixed actors full-bleed
  [
    { kind: 'pixel', packId: 'anime', archetype: 'watcher', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'arctic', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'tracker', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-crystal', archetype: 'watcher', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'coordinator', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'sentinel', tier: 'wave' },
    { kind: 'pixel', packId: 'spirits', archetype: 'alpha', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'tracker', tier: 'wave' },
    { kind: 'pixel', packId: 'bots', archetype: 'coordinator', state: 'special', aura: 'active' },
  ],
  // Row 3 (<-): 9 intermixed actors full-bleed
  [
    { kind: 'studio3d', packId: 'studio3d-crystal', archetype: 'coordinator', tier: 'wave' },
    { kind: 'pixel', packId: 'bots', archetype: 'alpha', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d', archetype: 'alpha', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'hunter', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'arctic', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'arctic', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'hunter', tier: 'wave' },
    { kind: 'pixel', packId: 'pack', archetype: 'coordinator', state: 'special', pixelFx: 'argos-speaking' },
    { kind: 'studio3d', packId: 'studio3d-chrome', archetype: 'arctic', tier: 'wave' },
  ],
  // Row 4 (->): 9 intermixed actors full-bleed
  [
    { kind: 'pixel', packId: 'anime', archetype: 'sentinel', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-crystal', archetype: 'coordinator', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'watcher', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d-plush', archetype: 'coordinator', tier: 'wave' },
    { kind: 'pixel', packId: 'spirits', archetype: 'arctic', state: 'special', aura: 'active' },
    { kind: 'studio3d', packId: 'studio3d', archetype: 'tracker', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'alpha', state: 'special', aura: 'surge' },
    { kind: 'studio3d', packId: 'studio3d-jelly', archetype: 'watcher', tier: 'wave' },
    { kind: 'pixel', packId: 'anime', archetype: 'tracker', state: 'special', aura: 'active' },
  ],
] as const;

export const TEASER_AGENT_LOGOS = [
  { name: 'Antigravity', src: 'brand/logos/agent-antigravity.png' },
  { name: 'Claude', src: 'brand/logos/agent-claude.png' },
  { name: 'Codex', src: 'brand/logos/agent-codex-onDark.png' },
  { name: 'Gemini', src: 'brand/logos/agent-gemini-onDark.png' },
  { name: 'Cursor', src: 'brand/logos/agent-cursor-onDark.png' },
  { name: 'Copilot', src: 'brand/logos/agent-copilot-onDark.png' },
  { name: 'Grok', src: 'brand/logos/agent-grok-onDark.png' },
  { name: 'Kimi', src: 'brand/logos/agent-kimi-onDark.png' },
  { name: 'DeepSeek', src: 'brand/logos/agent-deepseek.png' },
  { name: 'Qwen', src: 'brand/logos/agent-qwen-code-onDark.png' },
  { name: 'Aider', src: 'brand/logos/agent-aider-onDark.png' },
  { name: 'OpenCode', src: 'brand/logos/agent-opencode-onDark.png' },
  { name: 'Cline', src: 'brand/logos/agent-cline-onDark.png' },
  { name: 'Goose', src: 'brand/logos/agent-goose-onDark.png' },
] as const;

export const TEASER_TOOL_LOGOS_LEFT = [
  { name: 'GitHub', src: 'brand/logos/plugin-github-onDark.png' },
  { name: 'Linear', src: 'brand/logos/plugin-linear-onDark.png' },
  { name: 'Slack', src: 'brand/logos/plugin-slack.png' },
  { name: 'Gmail', src: 'brand/logos/plugin-gmail.png' },
] as const;

export const TEASER_TOOL_LOGOS_RIGHT = [
  { name: 'Supabase', src: 'brand/logos/plugin-supabase-onDark.png' },
  { name: 'Vercel', src: 'brand/logos/plugin-vercel-onDark.png' },
  { name: 'Sentry', src: 'brand/logos/plugin-sentry-onDark.png' },
  { name: 'Notion', src: 'brand/logos/plugin-notion-onDark.png' },
] as const;

export const TEASER_ROUTE_OUTPUTS = [
  'plan',
  'code',
  'voice',
  'swarm',
  'browse',
  'diffs',
  'ship',
] as const;

export const TEASER_AUDIO_SRC = 'audio/teaser-01-master.wav';
