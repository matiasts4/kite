import type { PackBreedId, PackRigGait } from './pack/packRigKinematics';

export type PackArchetypeId =
  | 'alpha'
  | 'tracker'
  | 'hunter'
  | 'sentinel'
  | 'scout'
  | 'watcher';

export type PackPixelState =
  | 'working'
  | 'waiting'
  | 'needs_you'
  | 'done'
  | 'issue'
  | 'retired';

export type PackPoseId =
  | 'prowl-working'
  | 'alpha-guard'
  | 'tracker-stride'
  | 'arctic-stride'
  | 'resting-sleeping'
  | 'howling-alert';

export interface PackCharacterMeta {
  id: PackArchetypeId;
  name: string;
  spanishName: string;
  roleTitle: string;
  bustSrc: string;
  rigBreed: PackBreedId;
  toneClass: string;
}

export interface PackPoseMeta {
  id: PackPoseId;
  src: string;
  label: string;
  mood: 'working' | 'guard' | 'resting' | 'alert';
}

export interface ResolvePackCharacterInput {
  name?: string | null;
  role?: string | null;
  systemRole?: string | null;
  typeName?: string | null;
  isCoordinator?: boolean;
}

export interface ResolvePackPoseInput extends ResolvePackCharacterInput {
  state?: string | null;
  failureKind?: string | null;
  isStalled?: boolean;
}

export const PACK_CHARACTERS: Record<PackArchetypeId, PackCharacterMeta> = {
  alpha: {
    id: 'alpha',
    name: 'Alpha',
    spanishName: 'Lobo Alfa',
    roleTitle: 'Coordinator',
    bustSrc: '/assets/pack/busts/a1-alpha-coordinator.png',
    rigBreed: 'b2-alpha',
    toneClass: 'pack-tone--alpha',
  },
  tracker: {
    id: 'tracker',
    name: 'Tracker',
    spanishName: 'Galgo Rastreador',
    roleTitle: 'Explore',
    bustSrc: '/assets/pack/busts/a2-tracker-explore.png',
    rigBreed: 'b3-tracker',
    toneClass: 'pack-tone--tracker',
  },
  hunter: {
    id: 'hunter',
    name: 'Hunter',
    spanishName: 'Dóberman Cazador',
    roleTitle: 'Code',
    bustSrc: '/assets/pack/busts/a3-hunter-code.png',
    rigBreed: 'b5-hunter',
    toneClass: 'pack-tone--hunter',
  },
  sentinel: {
    id: 'sentinel',
    name: 'Sentinel',
    spanishName: 'Pastor Centinela',
    roleTitle: 'Review',
    bustSrc: '/assets/pack/busts/a4-sentinel-review.png',
    rigBreed: 'b6-sentinel',
    toneClass: 'pack-tone--sentinel',
  },
  scout: {
    id: 'scout',
    name: 'Scout',
    spanishName: 'Lobo Ártico',
    roleTitle: 'Browser',
    bustSrc: '/assets/pack/busts/a5-scout-browser.png',
    rigBreed: 'b4-arctic',
    toneClass: 'pack-tone--scout',
  },
  watcher: {
    id: 'watcher',
    name: 'Watcher',
    spanishName: 'Lobo Vigía',
    roleTitle: 'Monitor',
    bustSrc: '/assets/pack/busts/a6-watcher-monitor.png',
    rigBreed: 'b1-prowl',
    toneClass: 'pack-tone--watcher',
  },
};

export const PACK_POSES: Record<PackPoseId, PackPoseMeta> = {
  'prowl-working': {
    id: 'prowl-working',
    src: '/assets/pack/fullbody/b1-prowl-working.png',
    label: 'Prowling',
    mood: 'working',
  },
  'alpha-guard': {
    id: 'alpha-guard',
    src: '/assets/pack/fullbody/b2-alpha-guard.png',
    label: 'On Guard',
    mood: 'guard',
  },
  'tracker-stride': {
    id: 'tracker-stride',
    src: '/assets/pack/fullbody/b3-tracker-stride.png',
    label: 'Tracking',
    mood: 'working',
  },
  'arctic-stride': {
    id: 'arctic-stride',
    src: '/assets/pack/fullbody/b4-arctic-stride.png',
    label: 'Scouting',
    mood: 'working',
  },
  'resting-sleeping': {
    id: 'resting-sleeping',
    src: '/assets/pack/fullbody/b5-resting-sleeping.png',
    label: 'Resting',
    mood: 'resting',
  },
  'howling-alert': {
    id: 'howling-alert',
    src: '/assets/pack/fullbody/b6-howling-alert.png',
    label: 'Alert',
    mood: 'alert',
  },
};

const FALLBACK_ARCHETYPES: readonly PackArchetypeId[] = [
  'hunter',
  'tracker',
  'sentinel',
  'scout',
];

function hashName(raw: string): number {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function norm(value?: string | null): string {
  return (value ?? '').trim().replace(/^@/, '').toLowerCase();
}

export function resolvePackArchetype(input: ResolvePackCharacterInput): PackArchetypeId {
  if (input.isCoordinator) return 'alpha';
  const name = norm(input.name);
  const role = norm(input.role);
  const sys = norm(input.systemRole);
  const typeName = norm(input.typeName);
  const combined = `${name} ${role} ${typeName}`.trim();

  if (
    name === 'coordinator' ||
    sys === 'coordinator' ||
    /\b(coordinator|orchestrator|architect|lead|alpha)\b/.test(combined)
  ) {
    return 'alpha';
  }
  if (
    sys === 'monitor' ||
    sys === 'narrator' ||
    /\b(monitor|narrator|watcher|watch|vigia|vigía|alert|stall)\b/.test(combined)
  ) {
    return 'watcher';
  }
  if (/\b(browser|android|ui|visual|scout|arctic|cdp|playwright|frontend-qa)\b/.test(combined)) {
    return 'scout';
  }
  if (/\b(review|reviewer|audit|verify|verifier|judge|security|qa|sentinel|test|tester)\b/.test(combined)) {
    return 'sentinel';
  }
  if (/\b(explore|explorer|research|researcher|search|tracker|finder|discover|docs|map)\b/.test(combined)) {
    return 'tracker';
  }
  if (/\b(code|coder|implement|builder|fix|debug|build|parser|hunter|worker|backend|frontend|dev)\b/.test(combined)) {
    return 'hunter';
  }

  const seed = name || combined || 'hunter';
  return FALLBACK_ARCHETYPES[hashName(seed) % FALLBACK_ARCHETYPES.length];
}

export function resolvePackCharacter(input: ResolvePackCharacterInput): PackCharacterMeta {
  return PACK_CHARACTERS[resolvePackArchetype(input)];
}

export function normalizePackState(
  state?: string | null,
  failureKind?: string | null,
  isStalled?: boolean,
): 'working' | 'resting' | 'alert' | 'killed' {
  const st = norm(state);
  if (st === 'killed' || st === 'retired') return 'killed';
  if (
    Boolean(failureKind && failureKind.trim()) ||
    Boolean(isStalled) ||
    st === 'error' ||
    st === 'failed' ||
    st === 'issue' ||
    st === 'alert' ||
    st === 'needs_you' ||
    st === 'needs-you' ||
    st === 'needs'
  ) {
    return 'alert';
  }
  if (st === 'working' || st === 'running' || st === 'inprogress' || st === 'active') {
    return 'working';
  }
  return 'resting';
}

export function resolvePackPixelState(
  state?: string | null,
  failureKind?: string | null,
  isStalled?: boolean,
): PackPixelState {
  const st = norm(state);
  if (st === 'killed' || st === 'retired') return 'retired';
  if (st === 'needs_you' || st === 'needs-you' || st === 'needs') return 'needs_you';
  if (
    Boolean(failureKind && failureKind.trim()) ||
    Boolean(isStalled) ||
    st === 'error' ||
    st === 'failed' ||
    st === 'issue' ||
    st === 'alert'
  ) {
    return 'issue';
  }
  if (st === 'done' || st === 'completed' || st === 'complete') return 'done';
  if (st === 'working' || st === 'running' || st === 'inprogress' || st === 'active') {
    return 'working';
  }
  return 'waiting';
}

export function resolvePackPose(input: ResolvePackPoseInput): PackPoseMeta {
  const normalized = normalizePackState(input.state, input.failureKind, input.isStalled);
  const archetype = resolvePackArchetype(input);

  if (normalized === 'alert') {
    return PACK_POSES['howling-alert'];
  }
  if (normalized === 'resting' || normalized === 'killed') {
    if (input.isCoordinator || norm(input.name) === 'coordinator') {
      return PACK_POSES['alpha-guard'];
    }
    return PACK_POSES['resting-sleeping'];
  }
  if (input.isCoordinator || norm(input.name) === 'coordinator' || archetype === 'alpha') {
    return PACK_POSES['alpha-guard'];
  }
  if (archetype === 'watcher') {
    return PACK_POSES['howling-alert'];
  }
  if (archetype === 'tracker') {
    return PACK_POSES['tracker-stride'];
  }
  if (archetype === 'scout') {
    return PACK_POSES['arctic-stride'];
  }
  return PACK_POSES['prowl-working'];
}

export function resolvePackRigGait(input: ResolvePackPoseInput): PackRigGait | null {
  const normalized = normalizePackState(input.state, input.failureKind, input.isStalled);
  if (normalized === 'alert' || normalized === 'killed') {
    return null;
  }
  const archetype = resolvePackArchetype(input);
  if (normalized === 'working') {
    if (archetype === 'tracker' || archetype === 'hunter' || archetype === 'scout') {
      return 'run';
    }
    return 'walk';
  }
  const st = norm(input.state);
  if (input.isCoordinator || norm(input.name) === 'coordinator') {
    return 'idle';
  }
  if (st === 'waiting_on' || st === 'wait') {
    return 'idle';
  }
  return null;
}
