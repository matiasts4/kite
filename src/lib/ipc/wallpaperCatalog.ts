import { convertFileSrc } from '@tauri-apps/api/core';
import { invokeFlatCommand, isTauriEnvironment } from './core';

export type WallpaperCategory = 'atmospheric' | 'cosmos' | 'nature' | 'pack' | 'light';
export type WallpaperTone = 'dark' | 'light';

export interface WallpaperCatalogEntryDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: WallpaperCategory;
  tone: WallpaperTone;
  tags: string[];
  image: string;
  width: number;
  height: number;
  previewGradient: string;
  swatches: string[];
  downloadUrl: string;
  downloadSizeBytes: number;
  sha256: string;
  previewImageUrl?: string | null;
  previewImageSha256?: string | null;
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
}

export interface WallpaperCatalogFetchResult {
  sourceUrl: string;
  fetchedAtMs: number;
  entries: WallpaperCatalogEntryDto[];
  offlineFallback: boolean;
  warning?: string | null;
}

export interface InstalledWallpaperDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: WallpaperCategory;
  tone: WallpaperTone;
  tags: string[];
  image: string;
  previewImage: string;
  width: number;
  height: number;
  previewGradient: string;
  swatches: string[];
  diskSizeBytes: number;
  sha256: string;
  installedAtMs: number;
}

export interface UninstallWallpaperResultDto {
  id: string;
  removed: boolean;
  revertedToDefault: boolean;
}

/**
 * Resolves an installed wallpaper asset to a fast, cache-friendly `kite-wallpaper` URI
 * served directly from `%APPDATA%/Kite Code/wallpapers/<id>/<file>`.
 */
export function resolveWallpaperAssetUrl(
  wallpaperId: string,
  fileName: string,
  versionTag?: string,
): string {
  const cleanFile = fileName.replace(/^\/+/, '');
  const rawPath = `${wallpaperId}/${cleanFile}`;
  const query = versionTag ? `?v=${encodeURIComponent(versionTag)}` : '';
  if (isTauriEnvironment()) {
    try {
      return `${convertFileSrc(rawPath, 'kite-wallpaper')}${query}`;
    } catch {
      // Fall through to protocol URL fallback.
    }
  }
  return `http://kite-wallpaper.localhost/${rawPath}${query}`;
}

export async function listWallpaperCatalog(
  catalogUrl?: string | null,
): Promise<WallpaperCatalogFetchResult> {
  if (!isTauriEnvironment()) {
    return {
      sourceUrl: catalogUrl?.trim() || 'offline',
      fetchedAtMs: Date.now(),
      entries: [],
      offlineFallback: true,
      warning: 'Wallpaper Gallery requires the desktop runtime.',
    };
  }
  return invokeFlatCommand<WallpaperCatalogFetchResult>('list_wallpaper_catalog', {
    catalogUrl: catalogUrl ?? null,
  });
}

export async function listInstalledWallpapers(): Promise<InstalledWallpaperDto[]> {
  if (!isTauriEnvironment()) return [];
  return invokeFlatCommand<InstalledWallpaperDto[]>('list_installed_wallpapers');
}

export async function installWallpaperPack(
  id: string,
  catalogUrl?: string | null,
): Promise<InstalledWallpaperDto> {
  return invokeFlatCommand<InstalledWallpaperDto>('install_wallpaper_pack', {
    id,
    catalogUrl: catalogUrl ?? null,
  });
}

export async function uninstallWallpaperPack(
  id: string,
  activeBackdropId?: string | null,
): Promise<UninstallWallpaperResultDto> {
  return invokeFlatCommand<UninstallWallpaperResultDto>('uninstall_wallpaper_pack', {
    id,
    activeBackdropId: activeBackdropId ?? null,
  });
}

export async function sideloadLocalWallpaperPack(
  folderPath: string,
): Promise<InstalledWallpaperDto> {
  return invokeFlatCommand<InstalledWallpaperDto>('sideload_local_wallpaper_pack', {
    folderPath,
  });
}
