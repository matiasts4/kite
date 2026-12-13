import { useSyncExternalStore } from 'react';
import { isTauriEnvironment } from '../ipc/core';
import {
  listInstalledWallpapers,
  resolveWallpaperAssetUrl,
  type InstalledWallpaperDto,
} from '../ipc/wallpaperCatalog';
import {
  applyThemeCustomizationsToDocument,
  readThemeCustomizations,
  registerDynamicBackdropPresetId,
  sanitizeThemeCustomizations,
  unregisterDynamicBackdropPresetId,
  writeThemeCustomizations,
  type BackdropPresetId,
} from '../themeCustomizations';

export interface InstalledWallpaperRuntime {
  dto: InstalledWallpaperDto;
  imageUrl: string;
  previewUrl: string;
}

const INSTALLED_WALLPAPER_IDS_CACHE_KEY = 'kite.installedWallpaperIds';

const installedWallpapersMap = new Map<string, InstalledWallpaperRuntime>();
const listeners = new Set<() => void>();
let registryVersion = 0;
let cachedSnapshot: readonly InstalledWallpaperRuntime[] = [];
let hydrationPromise: Promise<readonly InstalledWallpaperRuntime[]> | null = null;
let autoHydrationStarted = false;

function persistInstalledWallpaperIdsCache(): void {
  if (typeof window === 'undefined') return;
  try {
    const ids = Array.from(installedWallpapersMap.keys()).sort();
    window.localStorage.setItem(INSTALLED_WALLPAPER_IDS_CACHE_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

function hydrateDynamicBackdropIdsFromCache(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(INSTALLED_WALLPAPER_IDS_CACHE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string') {
          registerDynamicBackdropPresetId(item);
        }
      }
    }
  } catch {
    // Ignore malformed cache entries.
  }
}

hydrateDynamicBackdropIdsFromCache();

function emitChange(): void {
  registryVersion += 1;
  cachedSnapshot = Array.from(installedWallpapersMap.values()).sort((a, b) =>
    a.dto.name.localeCompare(b.dto.name),
  );
  persistInstalledWallpaperIdsCache();
  for (const listener of listeners) {
    listener();
  }
}

function toRuntime(dto: InstalledWallpaperDto): InstalledWallpaperRuntime {
  return {
    dto,
    imageUrl: resolveWallpaperAssetUrl(dto.id, dto.image, dto.version),
    previewUrl: resolveWallpaperAssetUrl(dto.id, dto.previewImage || dto.image, dto.version),
  };
}

export function subscribeWallpaperRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWallpaperRegistryVersion(): number {
  return registryVersion;
}

export function getInstalledWallpapersSnapshot(): readonly InstalledWallpaperRuntime[] {
  return cachedSnapshot;
}

export function getInstalledWallpaperRuntime(id: string): InstalledWallpaperRuntime | null {
  return installedWallpapersMap.get(id) ?? null;
}

export function isWallpaperInstalled(id: string): boolean {
  return installedWallpapersMap.has(id);
}

export function resolveInstalledWallpaperUrl(id: string): string | null {
  return installedWallpapersMap.get(id)?.imageUrl ?? null;
}

export function registerInstalledWallpaperRuntime(
  dto: InstalledWallpaperDto,
): InstalledWallpaperRuntime {
  const runtime = toRuntime(dto);
  installedWallpapersMap.set(dto.id, runtime);
  registerDynamicBackdropPresetId(dto.id);
  emitChange();
  return runtime;
}

export function applyBackdropPresetGlobally(presetId: BackdropPresetId): void {
  const current = readThemeCustomizations();
  const next = sanitizeThemeCustomizations({
    ...current,
    backdrop: {
      ...current.backdrop,
      preset: presetId,
    },
  });
  writeThemeCustomizations(next);
  const applied = applyThemeCustomizationsToDocument(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: next.appearanceMode,
          customizations: next,
        },
      }),
    );
  }
}

export function unregisterInstalledWallpaperRuntime(id: string): void {
  const existed = installedWallpapersMap.delete(id);
  unregisterDynamicBackdropPresetId(id);
  if (existed) {
    if (typeof window !== 'undefined') {
      const current = readThemeCustomizations();
      if (current.backdrop.preset === id) {
        applyBackdropPresetGlobally('none');
      }
    }
    emitChange();
  }
}

export function clearInstalledWallpapersForTest(): void {
  for (const id of installedWallpapersMap.keys()) {
    unregisterDynamicBackdropPresetId(id);
  }
  installedWallpapersMap.clear();
  hydrationPromise = null;
  autoHydrationStarted = false;
  emitChange();
}

export async function hydrateInstalledWallpapers(
  force = false,
): Promise<readonly InstalledWallpaperRuntime[]> {
  if (!isTauriEnvironment()) {
    return cachedSnapshot;
  }
  if (!force && hydrationPromise) {
    return hydrationPromise;
  }
  hydrationPromise = (async () => {
    try {
      const dtos = await listInstalledWallpapers();
      for (const prevId of installedWallpapersMap.keys()) {
        unregisterDynamicBackdropPresetId(prevId);
      }
      installedWallpapersMap.clear();
      for (const dto of dtos) {
        installedWallpapersMap.set(dto.id, toRuntime(dto));
        registerDynamicBackdropPresetId(dto.id);
      }
      emitChange();
      return cachedSnapshot;
    } finally {
      hydrationPromise = null;
    }
  })();
  return hydrationPromise;
}

export function ensureWallpaperRegistryHydrated(): void {
  if (autoHydrationStarted || !isTauriEnvironment()) return;
  autoHydrationStarted = true;
  void hydrateInstalledWallpapers();
}

export function useInstalledWallpapers(): readonly InstalledWallpaperRuntime[] {
  ensureWallpaperRegistryHydrated();
  return useSyncExternalStore(
    subscribeWallpaperRegistry,
    getInstalledWallpapersSnapshot,
    getInstalledWallpapersSnapshot,
  );
}

export function useWallpaperRegistryVersion(): number {
  ensureWallpaperRegistryHydrated();
  return useSyncExternalStore(
    subscribeWallpaperRegistry,
    getWallpaperRegistryVersion,
    getWallpaperRegistryVersion,
  );
}
