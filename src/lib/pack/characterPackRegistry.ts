import { useSyncExternalStore } from 'react';
import { isTauriEnvironment } from '../ipc/core';
import {
  listInstalledCharacterPacks,
  readInstalledCharacterPack,
  resolveCharacterPackSpriteUrl,
  type CharacterArchetypeMetaDto,
  type CharacterAuraPhase,
  type InstalledCharacterPackDto,
  type KiteCharacterPackManifestDto,
} from '../ipc/characterPackCatalog';
import type {
  KiteCharacterPowerEntry,
  KiteCharacterStripEntry,
  KiteCharacterV2Archetype,
  KiteCharacterV2State,
} from '../pixelfx/kiteCharactersManifest.generated';
import {
  BUILT_IN_PACK_PIXEL_PRESETS,
  DEFAULT_PACK_PIXEL_PRESET,
  PACK_PIXEL_PRESET_CHANGE_EVENT,
  PACK_PIXEL_PRESET_STORAGE_KEY,
  readStoredPackPixelPreset,
  registerDynamicPackPresetId,
  unregisterDynamicPackPresetId,
  writeStoredPackPixelPreset,
  type PackPixelArchetype,
  type PackPixelPreset,
} from './packPixelPack';
import {
  BUILTIN_STUDIO3D_PACK_ID,
  STUDIO3D_BUILT_IN_PACK,
  getStudio3DCharacterPackById,
  isStudio3DCharacterPack,
  useInstalledStudio3DPacks,
} from './studio3dCharacterPacks';

export interface KiteCharacterAuraEntry {
  backSrc: string | null;
  frontSrc: string | null;
  width: number;
  height: number;
  frames: number;
  fps: number;
  durationMs: number;
  accent: string | null;
  phase: CharacterAuraPhase;
}

export interface InstalledCharacterPackRuntime {
  dto: InstalledCharacterPackDto;
  manifest: KiteCharacterPackManifestDto;
  entries: Record<KiteCharacterV2Archetype, Record<KiteCharacterV2State, KiteCharacterStripEntry>>;
  specials: Partial<Record<KiteCharacterV2Archetype, KiteCharacterPowerEntry>>;
  auras: Partial<Record<KiteCharacterV2Archetype, Partial<Record<CharacterAuraPhase, KiteCharacterAuraEntry>>>>;
}

export interface AvailableCharacterPresetItem {
  id: PackPixelPreset;
  name: string;
  builtIn: boolean;
  engine: 'studio3d' | 'pixel';
  version?: string;
  category?: string;
}

const ARCHETYPES: readonly KiteCharacterV2Archetype[] = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

const STATES: readonly KiteCharacterV2State[] = [
  'working',
  'waiting',
  'needs_you',
  'done',
  'issue',
  'retired',
];

const AURA_PHASES: readonly CharacterAuraPhase[] = [
  'idle',
  'active',
  'surge',
  'alert',
];

export const BUILT_IN_CANINE_ARCHETYPE_META: Record<
  PackPixelArchetype,
  CharacterArchetypeMetaDto
> = {
  coordinator: {
    label: 'Argos Lead',
    subtitle: 'Obsidian & Gold · Guardian',
    power: { name: 'Cobalt Howl', accent: '#38bdf8' },
  },
  alpha: {
    label: 'Timber Wolf',
    subtitle: 'Silver-Cream · Amber Gaze',
    power: { name: 'Lunar Surge', accent: '#f59e0b' },
  },
  tracker: {
    label: 'Sighthound',
    subtitle: 'Aerodynamic Silver · Cyan Optics',
    power: { name: 'Sonic Dash', accent: '#22d3ee' },
  },
  hunter: {
    label: 'Doberman',
    subtitle: 'Jet-Black & Rust · Violet Focus',
    power: { name: 'Shadow Fang', accent: '#a855f7' },
  },
  sentinel: {
    label: 'Belgian Shepherd',
    subtitle: 'Sable & Charcoal · Emerald Guard',
    power: { name: 'Aegis Roar', accent: '#10b981' },
  },
  arctic: {
    label: 'Arctic Wolf',
    subtitle: 'Glacier White · Frost Blue',
    power: { name: 'Frost Nova', accent: '#60a5fa' },
  },
  watcher: {
    label: 'Nocturnal Wolf',
    subtitle: 'Moonlit Indigo · Vigilant',
    power: { name: 'Starlight Gaze', accent: '#818cf8' },
  },
};

const installedPacksMap = new Map<string, InstalledCharacterPackRuntime>();
const listeners = new Set<() => void>();
let registryVersion = 0;
let cachedListSnapshot: readonly InstalledCharacterPackRuntime[] = [];
let hydrationPromise: Promise<readonly InstalledCharacterPackRuntime[]> | null = null;
let autoHydrationStarted = false;

function emitChange(): void {
  registryVersion += 1;
  cachedListSnapshot = Array.from(installedPacksMap.values()).sort((a, b) =>
    a.dto.name.localeCompare(b.dto.name),
  );
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeCharacterPackRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCharacterPackRegistryVersion(): number {
  return registryVersion;
}

export function getInstalledCharacterPacksSnapshot(): readonly InstalledCharacterPackRuntime[] {
  return cachedListSnapshot;
}

export function getInstalledCharacterPackRuntime(
  id: string,
): InstalledCharacterPackRuntime | null {
  return installedPacksMap.get(id) ?? null;
}

export function isInstalledCharacterPack(id: string): boolean {
  return installedPacksMap.has(id);
}

export function hasCustomArchetypeLabels(id: string): boolean {
  return isStudio3DCharacterPack(id) || installedPacksMap.has(id);
}

function buildRuntimeEntries(
  manifest: KiteCharacterPackManifestDto,
): Record<KiteCharacterV2Archetype, Record<KiteCharacterV2State, KiteCharacterStripEntry>> {
  const durationMs = Math.max(
    125,
    Math.round((manifest.frames / Math.max(1, manifest.fps)) * 1000),
  );
  const out = {} as Record<
    KiteCharacterV2Archetype,
    Record<KiteCharacterV2State, KiteCharacterStripEntry>
  >;
  for (const arch of ARCHETYPES) {
    const stateMap = {} as Record<KiteCharacterV2State, KiteCharacterStripEntry>;
    for (const st of STATES) {
      const relPath = manifest.sprites[arch][st];
      stateMap[st] = {
        src: resolveCharacterPackSpriteUrl(manifest.id, relPath, manifest.version),
        width: manifest.frameWidth,
        height: manifest.frameHeight,
        frames: manifest.frames,
        fps: manifest.fps,
        durationMs,
        bytes: 0,
      };
    }
    out[arch] = stateMap;
  }
  return out;
}

function buildRuntimeSpecials(
  manifest: KiteCharacterPackManifestDto,
): Partial<Record<KiteCharacterV2Archetype, KiteCharacterPowerEntry>> {
  const frames = manifest.specialFrames && manifest.specialFrames > 0 ? manifest.specialFrames : manifest.frames;
  const fps = manifest.specialFps && manifest.specialFps > 0 ? manifest.specialFps : Math.max(12, manifest.fps);
  const durationMs = Math.max(125, Math.round((frames / Math.max(1, fps)) * 1000));
  const out: Partial<Record<KiteCharacterV2Archetype, KiteCharacterPowerEntry>> = {};
  for (const arch of ARCHETYPES) {
    const relPath = manifest.sprites[arch]?.special;
    if (!relPath) continue;
    const archMeta = manifest.archetypes?.[arch];
    out[arch] = {
      src: resolveCharacterPackSpriteUrl(manifest.id, relPath, manifest.version),
      width: manifest.frameWidth,
      height: manifest.frameHeight,
      frames,
      fps,
      durationMs,
      bytes: 0,
      powerName: archMeta?.power?.name ?? archMeta?.label ?? arch,
      powerAccent: archMeta?.power?.accent ?? '#38bdf8',
    };
  }
  return out;
}

function buildRuntimeAuras(
  manifest: KiteCharacterPackManifestDto,
): Partial<Record<KiteCharacterV2Archetype, Partial<Record<CharacterAuraPhase, KiteCharacterAuraEntry>>>> {
  if (!manifest.auras) return {};
  const width = manifest.auraWidth && manifest.auraWidth > 0 ? manifest.auraWidth : 64;
  const height = manifest.auraHeight && manifest.auraHeight > 0 ? manifest.auraHeight : 64;
  const frames = manifest.auraFrames && manifest.auraFrames > 0 ? manifest.auraFrames : 12;
  const fps = manifest.auraFps && manifest.auraFps > 0 ? manifest.auraFps : 12;
  const durationMs = Math.max(125, Math.round((frames / Math.max(1, fps)) * 1000));
  const out: Partial<
    Record<KiteCharacterV2Archetype, Partial<Record<CharacterAuraPhase, KiteCharacterAuraEntry>>>
  > = {};

  for (const arch of ARCHETYPES) {
    const archAuras = manifest.auras[arch];
    if (!archAuras) continue;
    const phaseMap: Partial<Record<CharacterAuraPhase, KiteCharacterAuraEntry>> = {};
    let hasPhase = false;
    for (const phase of AURA_PHASES) {
      const spec = archAuras[phase];
      if (!spec) continue;
      const backPath = spec.back?.trim() || null;
      const frontPath = spec.front?.trim() || null;
      if (!backPath && !frontPath) continue;
      phaseMap[phase] = {
        backSrc: backPath ? resolveCharacterPackSpriteUrl(manifest.id, backPath, manifest.version) : null,
        frontSrc: frontPath ? resolveCharacterPackSpriteUrl(manifest.id, frontPath, manifest.version) : null,
        width,
        height,
        frames,
        fps,
        durationMs,
        accent: spec.accent?.trim() || null,
        phase,
      };
      hasPhase = true;
    }
    if (hasPhase) {
      out[arch] = phaseMap;
    }
  }
  return out;
}

export function registerInstalledCharacterPackRuntime(
  dto: InstalledCharacterPackDto,
  manifest: KiteCharacterPackManifestDto,
): InstalledCharacterPackRuntime {
  const runtime: InstalledCharacterPackRuntime = {
    dto,
    manifest,
    entries: buildRuntimeEntries(manifest),
    specials: buildRuntimeSpecials(manifest),
    auras: buildRuntimeAuras(manifest),
  };
  installedPacksMap.set(dto.id, runtime);
  registerDynamicPackPresetId(dto.id);
  emitChange();
  return runtime;
}

export function unregisterInstalledCharacterPackRuntime(id: string): void {
  const existed = installedPacksMap.delete(id);
  unregisterDynamicPackPresetId(id);
  if (existed) {
    if (typeof window !== 'undefined') {
      const active = readStoredPackPixelPreset();
      if (active === id) {
        writeStoredPackPixelPreset(DEFAULT_PACK_PIXEL_PRESET);
      }
    }
    emitChange();
  }
}

export function clearInstalledCharacterPacksForTest(): void {
  for (const id of installedPacksMap.keys()) {
    unregisterDynamicPackPresetId(id);
  }
  installedPacksMap.clear();
  hydrationPromise = null;
  autoHydrationStarted = false;
  emitChange();
}

export async function hydrateInstalledCharacterPacks(
  force = false,
): Promise<readonly InstalledCharacterPackRuntime[]> {
  if (!isTauriEnvironment()) {
    return cachedListSnapshot;
  }
  if (!force && hydrationPromise) {
    return hydrationPromise;
  }
  hydrationPromise = (async () => {
    try {
      const dtos = await listInstalledCharacterPacks();
      const loaded = await Promise.all(
        dtos.map(async (dto) => {
          try {
            const manifestDto = await readInstalledCharacterPack(dto.id);
            return { dto, manifest: manifestDto.manifest };
          } catch {
            return null;
          }
        }),
      );
      for (const prevId of installedPacksMap.keys()) {
        unregisterDynamicPackPresetId(prevId);
      }
      installedPacksMap.clear();
      for (const item of loaded) {
        if (!item) continue;
        installedPacksMap.set(item.dto.id, {
          dto: item.dto,
          manifest: item.manifest,
          entries: buildRuntimeEntries(item.manifest),
          specials: buildRuntimeSpecials(item.manifest),
          auras: buildRuntimeAuras(item.manifest),
        });
        registerDynamicPackPresetId(item.dto.id);
      }
      emitChange();

      // Re-notify active preset if localStorage holds a custom sideloaded slug now registered
      if (typeof window !== 'undefined') {
        try {
          const rawStored = window.localStorage.getItem(PACK_PIXEL_PRESET_STORAGE_KEY);
          if (rawStored && installedPacksMap.has(rawStored)) {
            window.dispatchEvent(
              new CustomEvent<PackPixelPreset>(PACK_PIXEL_PRESET_CHANGE_EVENT, {
                detail: rawStored,
              }),
            );
          }
        } catch {
          // Ignore restricted storage.
        }
      }
      return cachedListSnapshot;
    } finally {
      hydrationPromise = null;
    }
  })();
  return hydrationPromise;
}

export function ensureCharacterPackRegistryHydrated(): void {
  if (autoHydrationStarted || !isTauriEnvironment()) return;
  autoHydrationStarted = true;
  void hydrateInstalledCharacterPacks().catch(() => {
    // Allow non-Tauri or partially mocked test environments to fall back gracefully.
  });
}

export function getInstalledCharacterPackEntry(
  preset: string,
  archetype: KiteCharacterV2Archetype,
  state: KiteCharacterV2State,
): KiteCharacterStripEntry | null {
  const runtime = installedPacksMap.get(preset);
  if (!runtime) return null;
  return runtime.entries[archetype]?.[state] ?? null;
}

export function getInstalledCharacterPackSpecial(
  preset: string,
  archetype: KiteCharacterV2Archetype,
): KiteCharacterPowerEntry | null {
  const runtime = installedPacksMap.get(preset);
  if (!runtime) return null;
  return runtime.specials[archetype] ?? null;
}

export function getInstalledCharacterPackAura(
  packId: string,
  archetype: KiteCharacterV2Archetype,
  phase: CharacterAuraPhase,
): KiteCharacterAuraEntry | null {
  const runtime = installedPacksMap.get(packId);
  if (!runtime) return null;
  return runtime.auras[archetype]?.[phase] ?? null;
}

export function getCharacterPackArchetypeMeta(
  preset: string,
  archetype: PackPixelArchetype,
): CharacterArchetypeMetaDto {
  const studio3dPack = getStudio3DCharacterPackById(preset);
  if (studio3dPack?.archetypes?.[archetype]) {
    return studio3dPack.archetypes[archetype];
  }
  const runtime = installedPacksMap.get(preset);
  if (runtime?.manifest.archetypes?.[archetype]) {
    return runtime.manifest.archetypes[archetype];
  }
  return BUILT_IN_CANINE_ARCHETYPE_META[archetype];
}

export function useInstalledCharacterPacks(): readonly InstalledCharacterPackRuntime[] {
  ensureCharacterPackRegistryHydrated();
  return useSyncExternalStore(
    subscribeCharacterPackRegistry,
    getInstalledCharacterPacksSnapshot,
    getInstalledCharacterPacksSnapshot,
  );
}

export function useCharacterPackRegistryVersion(): number {
  ensureCharacterPackRegistryHydrated();
  return useSyncExternalStore(
    subscribeCharacterPackRegistry,
    getCharacterPackRegistryVersion,
    getCharacterPackRegistryVersion,
  );
}

export function useAvailableCharacterPresets(
  labels: {
    studio3d?: string;
    pack: string;
    prowl: string;
  },
  options?: { includeStudio3D?: boolean },
): readonly AvailableCharacterPresetItem[] {
  const includeStudio3D = options?.includeStudio3D ?? true;
  const installedPixel = useInstalledCharacterPacks();
  const installedStudio3D = useInstalledStudio3DPacks();

  const studio3dItems: AvailableCharacterPresetItem[] = includeStudio3D
    ? [
        {
          id: BUILTIN_STUDIO3D_PACK_ID,
          name: labels.studio3d ?? STUDIO3D_BUILT_IN_PACK.name,
          builtIn: true,
          engine: 'studio3d',
          version: STUDIO3D_BUILT_IN_PACK.version,
          category: STUDIO3D_BUILT_IN_PACK.category,
        },
        ...installedStudio3D.map((pack) => ({
          id: pack.id as PackPixelPreset,
          name: pack.name,
          builtIn: false,
          engine: 'studio3d' as const,
          version: pack.version,
          category: pack.category,
        })),
      ]
    : [];

  const pixelBuiltins: AvailableCharacterPresetItem[] = BUILT_IN_PACK_PIXEL_PRESETS.filter(
    (id) => !isStudio3DCharacterPack(id),
  ).map((id) => ({
    id,
    name: id === 'prowl' ? labels.prowl : labels.pack,
    builtIn: true,
    engine: 'pixel',
  }));

  const pixelDynamic: AvailableCharacterPresetItem[] = installedPixel.map((item) => ({
    id: item.dto.id,
    name: item.dto.name,
    builtIn: false,
    engine: 'pixel',
    version: item.dto.version,
    category: item.dto.category,
  }));

  return [...studio3dItems, ...pixelBuiltins, ...pixelDynamic];
}
