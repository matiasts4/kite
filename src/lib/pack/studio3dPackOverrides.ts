import { useSyncExternalStore } from 'react';
import {
  sanitizeStudioBot3DConfig,
  type StudioBot3DConfig,
} from '../../components/agent-presence/studio3d/types';
import type { Studio3DPackArchetype } from './studio3dCharacterPacks';

export const STUDIO3D_PACK_OVERRIDES_STORAGE_KEY = 'kite:studio3d-pack-overrides';
export const STUDIO3D_PACK_OVERRIDES_CHANGE_EVENT = 'kite:studio3d-pack-overrides-changed';

export type Studio3DPackOverrideMap = Record<
  string,
  Partial<Record<Studio3DPackArchetype, StudioBot3DConfig>>
>;

const VALID_ARCHETYPES = new Set<string>([
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
]);
const listeners = new Set<() => void>();
let initialized = false;
let overridesVersion = 0;
let cachedOverrides: Studio3DPackOverrideMap = {};

function readOverridesFromStorage(): Studio3DPackOverrideMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STUDIO3D_PACK_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: Studio3DPackOverrideMap = {};
    for (const [packId, rawPack] of Object.entries(parsed)) {
      if (!rawPack || typeof rawPack !== 'object' || Array.isArray(rawPack)) continue;
      const archMap: Partial<Record<Studio3DPackArchetype, StudioBot3DConfig>> = {};
      let count = 0;
      for (const [arch, rawBot] of Object.entries(rawPack as Record<string, unknown>)) {
        if (!VALID_ARCHETYPES.has(arch) || !rawBot || typeof rawBot !== 'object') continue;
        archMap[arch as Studio3DPackArchetype] = sanitizeStudioBot3DConfig(rawBot);
        count += 1;
      }
      if (count > 0) {
        clean[packId] = archMap;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  cachedOverrides = readOverridesFromStorage();
}

function emitOverridesChange(): void {
  overridesVersion += 1;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Never break subscribers on single listener failure
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent<number>(STUDIO3D_PACK_OVERRIDES_CHANGE_EVENT, {
          detail: overridesVersion,
        })
      );
    } catch {
      // Safe ignore in restricted runtimes
    }
  }
}

function persistOverrides(next: Studio3DPackOverrideMap): void {
  cachedOverrides = next;
  if (typeof window !== 'undefined') {
    try {
      if (Object.keys(next).length === 0) {
        window.localStorage.removeItem(STUDIO3D_PACK_OVERRIDES_STORAGE_KEY);
      } else {
        window.localStorage.setItem(STUDIO3D_PACK_OVERRIDES_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // Ignore storage quota errors
    }
  }
  emitOverridesChange();
}

export function getStudio3DPackOverrides(
  packId: string
): Readonly<Partial<Record<Studio3DPackArchetype, StudioBot3DConfig>>> {
  ensureInitialized();
  return cachedOverrides[packId] ?? {};
}

export function getStudio3DPackArchetypeOverride(
  packId: string,
  archetype: Studio3DPackArchetype
): StudioBot3DConfig | null {
  ensureInitialized();
  return cachedOverrides[packId]?.[archetype] ?? null;
}

export function isStudio3DPackArchetypeCustomized(
  packId: string,
  archetype: Studio3DPackArchetype
): boolean {
  return getStudio3DPackArchetypeOverride(packId, archetype) !== null;
}

export function getStudio3DPackCustomizedCount(packId: string): number {
  return Object.keys(getStudio3DPackOverrides(packId)).length;
}

export function saveStudio3DPackArchetypeOverride(
  packId: string,
  archetype: Studio3DPackArchetype,
  config: StudioBot3DConfig
): void {
  ensureInitialized();
  const sanitized = sanitizeStudioBot3DConfig(config);
  const existingPack = cachedOverrides[packId] ?? {};
  persistOverrides({
    ...cachedOverrides,
    [packId]: {
      ...existingPack,
      [archetype]: sanitized,
    },
  });
}

export function resetStudio3DPackArchetypeOverride(
  packId: string,
  archetype: Studio3DPackArchetype
): void {
  ensureInitialized();
  const existingPack = cachedOverrides[packId];
  if (!existingPack || !(archetype in existingPack)) return;
  const nextPack = { ...existingPack };
  delete nextPack[archetype];
  const nextAll = { ...cachedOverrides };
  if (Object.keys(nextPack).length === 0) {
    delete nextAll[packId];
  } else {
    nextAll[packId] = nextPack;
  }
  persistOverrides(nextAll);
}

export function resetStudio3DPackOverrides(packId: string): void {
  ensureInitialized();
  if (!(packId in cachedOverrides)) return;
  const nextAll = { ...cachedOverrides };
  delete nextAll[packId];
  persistOverrides(nextAll);
}

export function subscribeStudio3DPackOverrides(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === STUDIO3D_PACK_OVERRIDES_STORAGE_KEY) {
      cachedOverrides = readOverridesFromStorage();
      overridesVersion += 1;
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function getStudio3DPackOverridesVersion(): number {
  ensureInitialized();
  return overridesVersion;
}

export function useStudio3DPackOverridesVersion(): number {
  return useSyncExternalStore(
    subscribeStudio3DPackOverrides,
    getStudio3DPackOverridesVersion,
    () => 0
  );
}

export function clearStudio3DPackOverridesForTests(): void {
  initialized = true;
  cachedOverrides = {};
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STUDIO3D_PACK_OVERRIDES_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  emitOverridesChange();
}
