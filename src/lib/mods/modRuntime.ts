import {
  getRegisteredModById,
  listRegisteredMods,
  modAllowsDock,
  modSupportsSlot,
} from './modRegistry';
import { getManifestDefaultSlots, validateModConfigValue } from './modSchema';
import {
  MOD_SCOPES,
  isModExtensionSlot,
  isModRegion,
  matchesExtensionSlot,
  normalizeModRegion,
  type ActiveRegionMod,
  type KiteModManifest,
  type ModExtensionSlot,
  type ModRegion,
  type ModScope,
  type ModSlotQueryContext,
  type RegionModPreference,
  type RegionModsState,
  type RegisteredModEntry,
} from './modTypes';

export const REGION_MODS_STORAGE_KEY = 'kite.regionModsState.v1';
export const REGION_MODS_CHANGED_EVENT = 'kite:region-mods-changed';

/**
 * Clean migration map for retired v1 standalone catalog packs onto their v2 successors.
 * Hydrating legacy preferences migrates enabled retired entries without duplicating and drops orphans.
 */
export const RETIRED_MOD_MIGRATIONS: Readonly<Record<string, string>> = {
  'bomb-sprint': 'focus-timer',
  'focus-hud': 'quotas',
  'review-radar': 'git-timeline',
  'workspace-vitals': 'git-timeline',
  'git-worktree-pulse': 'git-timeline',
  'agent-trail': 'agent-radar',
  'swarm-mini-tree': 'agent-radar',
  'kitespace-slots': 'kitespace-spaces',
  'peer-radar-mini': 'kitespace-spaces',
  'kitespace-bridge': 'kitespace-spaces',
};

export interface RegionModsChangedEventDetail {
  state: RegionModsState;
}

const MOD_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeConfigRecord(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, unknown> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(raw)) {
    if (PROTOTYPE_KEYS.has(k) || !k) continue;
    clean[k] = v;
    hasAny = true;
  }
  return hasAny ? clean : undefined;
}

function sanitizeWorkspaceConfig(
  raw: unknown
): Record<string, Record<string, unknown>> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const clean: Record<string, Record<string, unknown>> = {};
  let hasAny = false;
  for (const [wsId, cfg] of Object.entries(raw)) {
    if (PROTOTYPE_KEYS.has(wsId) || !wsId.trim()) continue;
    const sanitized = sanitizeConfigRecord(cfg);
    if (sanitized) {
      clean[wsId] = sanitized;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

function filterCompatibleMigratedRegions(
  successorId: string,
  regions: readonly ModExtensionSlot[]
): ModExtensionSlot[] {
  const successorEntry = getRegisteredModById(successorId);
  if (!successorEntry) {
    return [...regions];
  }
  const compatible = regions.filter((slot) => modSupportsSlot(successorEntry.manifest, slot));
  return compatible.length > 0 ? compatible : getManifestDefaultSlots(successorEntry.manifest);
}

function normalizeStateWithMeta(raw: unknown): { state: RegionModsState; migrated: boolean } {
  if (!isPlainRecord(raw)) return { state: { enabledById: {} }, migrated: false };
  const source = isPlainRecord(raw.enabledById) ? raw.enabledById : {};
  const enabledById: Record<string, RegionModPreference> = {};
  const pendingRetired: Array<{ successorId: string; pref: RegionModPreference }> = [];
  let fallbackOrder = 0;
  let migrated = false;

  for (const [id, pref] of Object.entries(source)) {
    if (!MOD_ID_RE.test(id) || id === 'default') continue;
    if (!isPlainRecord(pref)) continue;
    if (typeof pref.enabled !== 'boolean') continue;

    let regions: ModExtensionSlot[];
    if (Array.isArray(pref.regions)) {
      const seen = new Set<ModExtensionSlot>();
      regions = [];
      for (const item of pref.regions) {
        if (isModExtensionSlot(item) && !seen.has(item)) {
          seen.add(item);
          regions.push(item);
        }
      }
    } else if (isModRegion(pref.region)) {
      // Seamless v1 -> v2 auto-migration
      regions = [pref.region];
    } else if (isModExtensionSlot(pref.region)) {
      regions = [pref.region];
    } else {
      continue;
    }

    const region: ModRegion = isModRegion(pref.region)
      ? pref.region
      : regions.length > 0
        ? normalizeModRegion(regions[0])
        : 'right-dock';

    const order =
      typeof pref.order === 'number' && Number.isFinite(pref.order)
        ? Math.floor(pref.order)
        : fallbackOrder;
    fallbackOrder += 1;

    const scope: ModScope | undefined =
      typeof pref.scope === 'string' && (MOD_SCOPES as readonly string[]).includes(pref.scope)
        ? (pref.scope as ModScope)
        : undefined;

    const config = sanitizeConfigRecord(pref.config);
    const workspaceConfig = sanitizeWorkspaceConfig(pref.workspaceConfig);

    const normalizedPref: RegionModPreference = {
      enabled: pref.enabled,
      region,
      regions,
      order,
      ...(typeof pref.collapsed === 'boolean' ? { collapsed: pref.collapsed } : {}),
      ...(scope ? { scope } : {}),
      ...(config ? { config } : {}),
      ...(workspaceConfig ? { workspaceConfig } : {}),
    };

    if (
      Object.prototype.hasOwnProperty.call(RETIRED_MOD_MIGRATIONS, id) &&
      !getRegisteredModById(id)
    ) {
      migrated = true;
      if (normalizedPref.enabled) {
        pendingRetired.push({ successorId: RETIRED_MOD_MIGRATIONS[id], pref: normalizedPref });
      }
      continue;
    }

    enabledById[id] = normalizedPref;
  }

  for (const { successorId, pref } of pendingRetired) {
    const incomingRegions = filterCompatibleMigratedRegions(successorId, pref.regions);
    const existing = enabledById[successorId];
    if (existing) {
      const mergedRegions = [...existing.regions];
      const seen = new Set<ModExtensionSlot>(mergedRegions);
      for (const slot of incomingRegions) {
        if (!seen.has(slot)) {
          seen.add(slot);
          mergedRegions.push(slot);
        }
      }
      enabledById[successorId] = {
        ...existing,
        enabled: true,
        regions: mergedRegions,
        region:
          mergedRegions.length > 0 ? normalizeModRegion(mergedRegions[0]) : existing.region,
      };
    } else {
      enabledById[successorId] = {
        ...pref,
        enabled: true,
        regions: incomingRegions,
        region:
          incomingRegions.length > 0 ? normalizeModRegion(incomingRegions[0]) : pref.region,
      };
    }
  }

  return { state: { enabledById }, migrated };
}

function persistRegionModsState(state: RegionModsState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (Object.keys(state.enabledById).length === 0) {
      localStorage.removeItem(REGION_MODS_STORAGE_KEY);
    } else {
      localStorage.setItem(REGION_MODS_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function dispatchRegionModsChanged(state: RegionModsState): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<RegionModsChangedEventDetail>(REGION_MODS_CHANGED_EVENT, {
      detail: { state },
    })
  );
}

function nextOrderForState(state: RegionModsState): number {
  let maxOrder = -1;
  for (const pref of Object.values(state.enabledById)) {
    if (pref.order > maxOrder) maxOrder = pref.order;
  }
  return maxOrder + 1;
}

function hasCustomMetadata(pref: RegionModPreference | undefined): boolean {
  if (!pref) return false;
  if (pref.config && Object.keys(pref.config).length > 0) return true;
  if (pref.workspaceConfig && Object.keys(pref.workspaceConfig).length > 0) return true;
  if (pref.collapsed !== undefined) return true;
  if (pref.scope !== undefined && pref.scope !== 'global') return true;
  return false;
}

function resolveEffectiveRegions(
  entry: RegisteredModEntry,
  pref: RegionModPreference | undefined
): ModExtensionSlot[] {
  if (pref) {
    return pref.regions.filter((slot) => modSupportsSlot(entry.manifest, slot));
  }
  return getManifestDefaultSlots(entry.manifest);
}

function buildActiveMod(
  entry: RegisteredModEntry,
  pref: RegionModPreference,
  matchedSlot: ModExtensionSlot,
  effectiveRegions: ModExtensionSlot[]
): ActiveRegionMod {
  return {
    entry,
    manifest: entry.manifest,
    region: normalizeModRegion(matchedSlot),
    slot: matchedSlot,
    regions: effectiveRegions,
    order: pref.order,
    ...(pref.collapsed !== undefined ? { collapsed: pref.collapsed } : {}),
    scope: pref.scope ?? entry.manifest.defaultScope ?? 'global',
    enabled: true,
  };
}

function sortByOrderThenRegistry(
  items: Array<{ active: ActiveRegionMod; registryIndex: number }>
): ActiveRegionMod[] {
  return items
    .sort((a, b) => a.active.order - b.active.order || a.registryIndex - b.registryIndex)
    .map((item) => item.active);
}

/**
 * Reads persisted Region Mods state lazily from localStorage.
 * Auto-migrates v1 `{ enabled, region }` entries into v2 `{ enabled, region, regions, order }`.
 */
export function readRegionModsState(): RegionModsState {
  try {
    if (typeof localStorage === 'undefined') return { enabledById: {} };
    const raw = localStorage.getItem(REGION_MODS_STORAGE_KEY);
    if (!raw) return { enabledById: {} };
    const parsed: unknown = JSON.parse(raw);
    const { state, migrated } = normalizeStateWithMeta(parsed);
    if (migrated) {
      persistRegionModsState(state);
    }
    return state;
  } catch {
    return { enabledById: {} };
  }
}

export function isModEnabled(id: string): boolean {
  return Boolean(readRegionModsState().enabledById[id]?.enabled);
}

export function getModAssignedRegion(id: string): ModRegion | null {
  const entry = getRegisteredModById(id);
  if (!entry) return null;
  const pref = readRegionModsState().enabledById[id];
  if (pref && entry.manifest.allowedRegions.includes(pref.region)) {
    return pref.region;
  }
  return entry.manifest.defaultRegion;
}

export function getModAssignedRegions(id: string): ModExtensionSlot[] {
  const entry = getRegisteredModById(id);
  if (!entry) return [];
  const pref = readRegionModsState().enabledById[id];
  return resolveEffectiveRegions(entry, pref);
}

export function getModScope(id: string): ModScope {
  const pref = readRegionModsState().enabledById[id];
  if (pref?.scope) return pref.scope;
  const entry = getRegisteredModById(id);
  return entry?.manifest.defaultScope ?? 'global';
}

export function enableMod(id: string, region?: ModExtensionSlot): RegionModsState {
  const entry = getRegisteredModById(id);
  const current = readRegionModsState();
  if (!entry) return current;

  const prev = current.enabledById[id];
  let resolvedRegions: ModExtensionSlot[];
  if (region && modSupportsSlot(entry.manifest, region)) {
    resolvedRegions = [region];
  } else if (prev && prev.regions.length > 0) {
    const validPrev = prev.regions.filter((slot) => modSupportsSlot(entry.manifest, slot));
    resolvedRegions = validPrev.length > 0 ? validPrev : getManifestDefaultSlots(entry.manifest);
  } else {
    resolvedRegions = getManifestDefaultSlots(entry.manifest);
  }

  const primaryRegion =
    resolvedRegions.length > 0
      ? normalizeModRegion(resolvedRegions[0])
      : entry.manifest.defaultRegion;

  const next: RegionModsState = {
    enabledById: {
      ...current.enabledById,
      [id]: {
        ...(prev ?? {}),
        enabled: true,
        region: primaryRegion,
        regions: resolvedRegions,
        order: prev?.order ?? nextOrderForState(current),
      },
    },
  };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function disableMod(id: string): RegionModsState {
  const current = readRegionModsState();
  const prev = current.enabledById[id];
  if (!prev?.enabled) return current;

  const nextMap = { ...current.enabledById };
  if (hasCustomMetadata(prev)) {
    nextMap[id] = { ...prev, enabled: false };
  } else {
    delete nextMap[id];
  }
  const next: RegionModsState = { enabledById: nextMap };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function toggleMod(id: string, region?: ModExtensionSlot): RegionModsState {
  if (isModEnabled(id)) {
    return disableMod(id);
  }
  return enableMod(id, region);
}

export function setModRegion(id: string, region: ModRegion): RegionModsState {
  const entry = getRegisteredModById(id);
  const current = readRegionModsState();
  if (!entry || !entry.manifest.allowedRegions.includes(region)) {
    return current;
  }

  const prev = current.enabledById[id];
  const wasEnabled = Boolean(prev?.enabled);
  const nextMap = { ...current.enabledById };
  if (!wasEnabled && region === entry.manifest.defaultRegion && !hasCustomMetadata(prev)) {
    delete nextMap[id];
  } else {
    nextMap[id] = {
      ...(prev ?? {}),
      enabled: wasEnabled,
      region,
      regions: [region],
      order: prev?.order ?? nextOrderForState(current),
    };
  }

  const next: RegionModsState = { enabledById: nextMap };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function setModRegions(modId: string, regions: ModExtensionSlot[]): RegionModsState {
  const entry = getRegisteredModById(modId);
  const current = readRegionModsState();
  if (!entry) return current;

  const seen = new Set<ModExtensionSlot>();
  const validRegions: ModExtensionSlot[] = [];
  for (const slot of regions) {
    if (isModExtensionSlot(slot) && modSupportsSlot(entry.manifest, slot) && !seen.has(slot)) {
      seen.add(slot);
      validRegions.push(slot);
    }
  }

  const prev = current.enabledById[modId];
  const wasEnabled = Boolean(prev?.enabled);
  const primaryRegion =
    validRegions.length > 0 ? normalizeModRegion(validRegions[0]) : entry.manifest.defaultRegion;

  const next: RegionModsState = {
    enabledById: {
      ...current.enabledById,
      [modId]: {
        ...(prev ?? {}),
        enabled: wasEnabled,
        region: primaryRegion,
        regions: validRegions,
        order: prev?.order ?? nextOrderForState(current),
      },
    },
  };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

/**
 * Adds or removes an extension slot/region in a mod's `regions[]` array
 * without force-enabling a disabled mod.
 */
export function toggleModRegion(modId: string, region: ModExtensionSlot): RegionModsState {
  const entry = getRegisteredModById(modId);
  const current = readRegionModsState();
  if (!entry || !modSupportsSlot(entry.manifest, region)) return current;

  const prev = current.enabledById[modId];
  const existing = resolveEffectiveRegions(entry, prev);
  const hasRegion = existing.some((slot) => slot === region);
  const nextRegions = hasRegion
    ? existing.filter((slot) => slot !== region)
    : [...existing, region];

  return setModRegions(modId, nextRegions);
}

export function reorderRegionMod(
  region: ModExtensionSlot,
  modId: string,
  directionOrIndex: 'up' | 'down' | number
): RegionModsState {
  const current = readRegionModsState();
  const activeInSlot = getActiveModsForSlot(region);
  const currentIndex = activeInSlot.findIndex((item) => item.manifest.id === modId);
  if (currentIndex === -1 || activeInSlot.length < 2) return current;

  let targetIndex: number;
  if (directionOrIndex === 'up') {
    targetIndex = Math.max(0, currentIndex - 1);
  } else if (directionOrIndex === 'down') {
    targetIndex = Math.min(activeInSlot.length - 1, currentIndex + 1);
  } else if (Number.isFinite(directionOrIndex)) {
    targetIndex = Math.max(0, Math.min(activeInSlot.length - 1, Math.floor(directionOrIndex)));
  } else {
    return current;
  }

  if (targetIndex === currentIndex) return current;

  const reordered = [...activeInSlot];
  const [moved] = reordered.splice(currentIndex, 1);
  reordered.splice(targetIndex, 0, moved);

  const nextMap = { ...current.enabledById };
  reordered.forEach((item, idx) => {
    const id = item.manifest.id;
    const prev = nextMap[id];
    if (prev) {
      nextMap[id] = { ...prev, order: idx };
    }
  });

  const next: RegionModsState = { enabledById: nextMap };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function setModCollapsed(modId: string, collapsed: boolean): RegionModsState {
  const entry = getRegisteredModById(modId);
  const current = readRegionModsState();
  if (!entry) return current;

  const prev = current.enabledById[modId];
  const next: RegionModsState = {
    enabledById: {
      ...current.enabledById,
      [modId]: {
        ...(prev ?? {
          enabled: false,
          region: entry.manifest.defaultRegion,
          regions: getManifestDefaultSlots(entry.manifest),
          order: nextOrderForState(current),
        }),
        collapsed,
      },
    },
  };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function setModScope(modId: string, scope: ModScope): RegionModsState {
  const entry = getRegisteredModById(modId);
  const current = readRegionModsState();
  if (!entry || !(MOD_SCOPES as readonly string[]).includes(scope)) return current;

  const prev = current.enabledById[modId];
  const next: RegionModsState = {
    enabledById: {
      ...current.enabledById,
      [modId]: {
        ...(prev ?? {
          enabled: false,
          region: entry.manifest.defaultRegion,
          regions: getManifestDefaultSlots(entry.manifest),
          order: nextOrderForState(current),
        }),
        scope,
      },
    },
  };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function setModConfigValue(
  modId: string,
  key: string,
  value: unknown,
  workspaceId?: string | null
): RegionModsState {
  const current = readRegionModsState();
  if (!MOD_ID_RE.test(modId) || !key || PROTOTYPE_KEYS.has(key)) return current;

  const entry = getRegisteredModById(modId);
  const field = entry?.manifest.configSchema?.find((f) => f.key === key);
  let validatedValue = value;
  if (field) {
    const check = validateModConfigValue(field, value);
    if (!check.ok) return current;
    validatedValue = check.value;
  }

  const prev = current.enabledById[modId];
  const basePref: RegionModPreference = prev ?? {
    enabled: false,
    region: entry?.manifest.defaultRegion ?? 'right-dock',
    regions: entry ? getManifestDefaultSlots(entry.manifest) : ['right-dock'],
    order: nextOrderForState(current),
  };

  const trimmedWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const updatedPref: RegionModPreference = trimmedWs
    ? {
        ...basePref,
        workspaceConfig: {
          ...(basePref.workspaceConfig ?? {}),
          [trimmedWs]: {
            ...(basePref.workspaceConfig?.[trimmedWs] ?? {}),
            [key]: validatedValue,
          },
        },
      }
    : {
        ...basePref,
        config: {
          ...(basePref.config ?? {}),
          [key]: validatedValue,
        },
      };

  const next: RegionModsState = {
    enabledById: {
      ...current.enabledById,
      [modId]: updatedPref,
    },
  };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

export function getModConfig(
  modId: string,
  manifest?: KiteModManifest | null,
  workspaceId?: string | null
): Record<string, unknown> {
  const resolvedManifest = manifest ?? getRegisteredModById(modId)?.manifest ?? null;
  const result: Record<string, unknown> = {};
  if (resolvedManifest?.configSchema) {
    for (const field of resolvedManifest.configSchema) {
      result[field.key] = field.defaultValue;
    }
  }

  const pref = readRegionModsState().enabledById[modId];
  if (pref?.config) {
    Object.assign(result, pref.config);
  }
  const trimmedWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (trimmedWs && pref?.workspaceConfig?.[trimmedWs]) {
    Object.assign(result, pref.workspaceConfig[trimmedWs]);
  }
  return result;
}

export function clearModConfig(modId: string, workspaceId?: string | null): RegionModsState {
  const current = readRegionModsState();
  const prev = current.enabledById[modId];
  if (!prev) return current;

  const trimmedWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const nextPref: RegionModPreference = { ...prev };
  if (trimmedWs) {
    if (nextPref.workspaceConfig && trimmedWs in nextPref.workspaceConfig) {
      const nextWs = { ...nextPref.workspaceConfig };
      delete nextWs[trimmedWs];
      if (Object.keys(nextWs).length === 0) {
        delete nextPref.workspaceConfig;
      } else {
        nextPref.workspaceConfig = nextWs;
      }
    }
  } else {
    delete nextPref.config;
    delete nextPref.workspaceConfig;
  }

  const entry = getRegisteredModById(modId);
  const nextMap = { ...current.enabledById };
  if (
    !nextPref.enabled &&
    !hasCustomMetadata(nextPref) &&
    (!entry || nextPref.region === entry.manifest.defaultRegion)
  ) {
    delete nextMap[modId];
  } else {
    nextMap[modId] = nextPref;
  }

  const next: RegionModsState = { enabledById: nextMap };
  persistRegionModsState(next);
  dispatchRegionModsChanged(next);
  return next;
}

/**
 * Decoupled RightDock availability: returns every enabled mod whose allowed regions/slots
 * include `'right-dock'`, even when its ambient projections only target `'sidebar'` or `'status-bar'`.
 */
export function getDockAvailableMods(): ActiveRegionMod[] {
  const state = readRegionModsState();
  const registered = listRegisteredMods();
  const matched: Array<{ active: ActiveRegionMod; registryIndex: number }> = [];

  registered.forEach((entry, registryIndex) => {
    const pref = state.enabledById[entry.manifest.id];
    if (!pref?.enabled || !modAllowsDock(entry.manifest)) return;
    const effectiveRegions = resolveEffectiveRegions(entry, pref);
    matched.push({
      active: buildActiveMod(entry, pref, 'right-dock', effectiveRegions),
      registryIndex,
    });
  });

  return sortByOrderThenRegistry(matched);
}

export function getActiveModsForSlot(
  slot: ModExtensionSlot,
  context?: ModSlotQueryContext
): ActiveRegionMod[] {
  const state = readRegionModsState();
  const registered = listRegisteredMods();
  const matched: Array<{ active: ActiveRegionMod; registryIndex: number }> = [];

  registered.forEach((entry, registryIndex) => {
    const pref = state.enabledById[entry.manifest.id];
    if (!pref?.enabled) return;

    const effectiveScope: ModScope = pref.scope ?? entry.manifest.defaultScope ?? 'global';
    if (context?.scope && effectiveScope !== context.scope) return;
    if (context && context.workspaceId === null && effectiveScope === 'workspace') return;

    const effectiveRegions = resolveEffectiveRegions(entry, pref);
    const matchingSlot = effectiveRegions.find((candidate) =>
      matchesExtensionSlot(candidate, slot)
    );
    if (!matchingSlot) return;

    matched.push({
      active: buildActiveMod(entry, pref, slot, effectiveRegions),
      registryIndex,
    });
  });

  return sortByOrderThenRegistry(matched);
}

export function getActiveModsForRegion(region?: ModRegion): ActiveRegionMod[] {
  if (region) {
    return getActiveModsForSlot(region);
  }

  const state = readRegionModsState();
  const registered = listRegisteredMods();
  const matched: Array<{ active: ActiveRegionMod; registryIndex: number }> = [];

  registered.forEach((entry, registryIndex) => {
    const pref = state.enabledById[entry.manifest.id];
    if (!pref?.enabled) return;
    const effectiveRegions = resolveEffectiveRegions(entry, pref);
    const primarySlot = effectiveRegions[0] ?? entry.manifest.defaultRegion;
    matched.push({
      active: buildActiveMod(entry, pref, primarySlot, effectiveRegions),
      registryIndex,
    });
  });

  return sortByOrderThenRegistry(matched);
}

export function resetRegionModsState(): RegionModsState {
  const empty: RegionModsState = { enabledById: {} };
  persistRegionModsState(empty);
  dispatchRegionModsChanged(empty);
  return empty;
}
