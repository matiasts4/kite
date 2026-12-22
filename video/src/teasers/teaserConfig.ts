/**
 * Kite Code Short Promo Teaser 01 (v5) — Single Source of Truth (`1080f = 18.000s @ 60fps`).
 *
 * Strictly locked to 120.00 BPM (9 exact bars) with a musical decelerating cadence:
 *   - Gear 1 (Bars 1–2, `0..240f`): Electric kinetic hook (`15f / 30f` bursts)
 *   - Gear 2 (Bars 3–8, `240..900f`): Decelerates into readable flagship feature beats
 *     (`60f` Routing Hub -> `90f` each core feature -> `150f = 2.50s` Kite Mobile spotlight -> `90f` Bento)
 *   - Gear 3 (Bar 9, `900..1080f`): `45f` Anime Legends Wave -> `15f` breath -> tight `2.00s` Finale
 *
 * At 48 kHz audio sample rate, `1080f @ 60fps = 864,000` exact integer samples.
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
  logoSweepStart: 45,       // 15f: 3D tilted sweeping 14-logo matrix (no stuck center logo)
  threadFlyStart: 60,       // 30f: Polished 3D diagonal flying Thread card + opposing worktree pill
  modeCrossStart: 90,       // 30f: Crossing `Code` <-> `Thread` pills + parallax Goku & Gojo
  act1End: 120,

  // Bar 2 (`120..240f`, 2.00–4.00s): Anime Legends Specialists + `Any model.`
  heroArchitectStart: 120,  // 30f: Gojo (Architect) opposing parallax reveal
  heroSecurityStart: 150,   // 30f: Zoro (Security) opposing parallax reveal
  heroBuilderStart: 180,    // 30f: Naruto (Builder) opposing parallax reveal
  anyModelStart: 210,       // 30f: `Any model.` dual opposing high-speed logo rails
  act2End: 240,

  // Bars 3–8 (`240..900f`, 4.00–15.00s): Decelerated Flagship Feature Showcase
  routingHubStart: 240,     // 60f (1.00s): Bare Kite mark flies into center, routes 7 agents -> 7 outputs, banks out right
  spotAndShipStart: 300,    // 90f (1.50s): `Spot & ship.` Diff gutter + flagship Obsidian Commit panel crossing + click @ 362f
  commitClickFrame: 362,
  voiceFlyStart: 390,       // 90f (1.50s): `Just say it.` Argos Orb Console + fine spectrum + 3 non-overlapping action cards + Levi
  swarmLanesStart: 480,     // 90f (1.50s): `Your swarm.` 4 flagship worktree cards gliding across opposing parallax lanes + 7 heroes
  browserDragStart: 570,    // 90f (1.50s): `Built-in browser.` Sleek RightDock Studio preview + live drag-resize CTA @ 600f + Goku
  browserClickFrame: 600,
  mobileSyncStart: 660,     // 150f (2.50s): HERO SPOTLIGHT `Desktop & Mobile.` 2-screen Kite Mobile v0.6.9 + Desktop Thread sync!
  mobileRowTapFrame: 702,   // local 42: Tap row 1 in Threads feed -> native `slide_from_right` into Thread Detail
  mobileApproveFrame: 762,  // local 102: Tap `✓ Allow` in ApprovalCard -> resolves Phone & Desktop simultaneously
  bentoStart: 810,          // 90f (1.50s): `All in one.` Flagship 4-corner Flying Exploded Bento (zero empty voids)
  act3End: 900,

  // Climax Wave + Breath (`900..960f`, 15.00–16.00s)
  animeWallStart: 900,      // 45f (0.75s): 35-Hero Living Anime Legends Wave (opposing horizontal parallax rows)
  breathStart: 945,         // 15f (0.25s): Crisp obsidian breath before finale impact

  // Bar 9 (`960..1080f`, 16.00–18.00s): Tight 2.00s Kite Flight Finale
  boomStart: 960,           // 16.00s: Resolve chord + Bare Kite mark swoops in cleanly from top-left
  typeStart: 964,           // "Kite Code" (9 chars x 2.5f -> completes ~986f)
  typeCharStep: 2.5,
  curtainStart: 984,        // `Desktop & Mobile` + platform glyphs + staggered 7-hero Anime Legends curtain call
  fadeOutStart: 1064,       // Clean 16f fade to pitch obsidian
  end: 1080,
} as const;

export const TEASER_BRAND_TEXT = 'Kite Code';

export type AnimeHeroId =
  | 'coordinator'
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'arctic'
  | 'watcher';

export type AnimeHeroState = 'working' | 'waiting' | 'needs_you' | 'done' | 'issue' | 'special';
export type AnimeAuraPhase = 'idle' | 'active' | 'surge' | 'alert';

export function animeSpritePath(hero: AnimeHeroId, state: AnimeHeroState): string {
  return `brand/anime-legends/sprites/${hero}-${state}.png`;
}

export function animeAuraPaths(hero: AnimeHeroId, phase: AnimeAuraPhase): { back: string; front: string } {
  return {
    back: `brand/anime-legends/auras/${hero}-${phase}-back.png`,
    front: `brand/anime-legends/auras/${hero}-${phase}-front.png`,
  };
}

export function animeSpriteFrameCount(state: AnimeHeroState): number {
  return state === 'special' ? 12 : 8;
}

export const TEASER_ANIME_ROLES = [
  {
    key: 'architect',
    label: 'Architect',
    subtitle: 'System & Specs',
    hero: 'arctic' as AnimeHeroId,
    state: 'special' as AnimeHeroState,
    aura: 'surge' as AnimeAuraPhase,
    polar: 'light' as const,
    direction: 1 as const,
  },
  {
    key: 'security',
    label: 'Security',
    subtitle: 'Review & Guards',
    hero: 'sentinel' as AnimeHeroId,
    state: 'special' as AnimeHeroState,
    aura: 'active' as AnimeAuraPhase,
    polar: 'dark' as const,
    direction: -1 as const,
  },
  {
    key: 'builder',
    label: 'Builder',
    subtitle: 'Fast Execution',
    hero: 'alpha' as AnimeHeroId,
    state: 'special' as AnimeHeroState,
    aura: 'surge' as AnimeAuraPhase,
    polar: 'light' as const,
    direction: 1 as const,
  },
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

export const TEASER_ALL_ANIME_HEROES: readonly AnimeHeroId[] = [
  'tracker',
  'hunter',
  'alpha',
  'coordinator',
  'arctic',
  'sentinel',
  'watcher',
] as const;

export const TEASER_AUDIO_SRC = 'audio/teaser-01-master.wav';
