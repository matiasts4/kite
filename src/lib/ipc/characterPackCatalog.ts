import { convertFileSrc } from '@tauri-apps/api/core';
import { invokeFlatCommand, isTauriEnvironment } from './core';
import type { PackPixelArchetype } from '../pack/packPixelPack';
import type { PackPixelState } from '../packCharacters';

export type CharacterPackCategory =
  | 'pets'
  | 'scifi'
  | 'anime'
  | 'monsters'
  | 'figurines'
  | 'fantasy';

export interface CharacterPowerMetaDto {
  name: string;
  accent?: string | null;
}

export interface CharacterArchetypeMetaDto {
  label: string;
  subtitle: string;
  power?: CharacterPowerMetaDto | null;
}

export type CharacterAuraPhase = 'idle' | 'active' | 'surge' | 'alert';

export interface CharacterAuraLayerSpecDto {
  back?: string | null;
  front?: string | null;
  accent?: string | null;
}

export interface CharacterPackPreviewMetaDto {
  previewImage: string;
  swatches: string[];
}

export interface KiteCharacterPackManifestDto {
  schemaVersion: number;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: CharacterPackCategory;
  tags: string[];
  frameWidth: number;
  frameHeight: number;
  frames: number;
  fps: number;
  specialFrames?: number | null;
  specialFps?: number | null;
  auraWidth?: number | null;
  auraHeight?: number | null;
  auraFrames?: number | null;
  auraFps?: number | null;
  archetypes: Record<PackPixelArchetype, CharacterArchetypeMetaDto>;
  sprites: Record<
    PackPixelArchetype,
    Record<PackPixelState, string> & { special?: string | null }
  >;
  auras?: Partial<
    Record<PackPixelArchetype, Partial<Record<CharacterAuraPhase, CharacterAuraLayerSpecDto>>>
  > | null;
  preview: CharacterPackPreviewMetaDto;
}

export interface CharacterCatalogEntryDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: CharacterPackCategory;
  tags: string[];
  frameWidth: number;
  frameHeight: number;
  frames: number;
  fps: number;
  specialFrames?: number | null;
  specialFps?: number | null;
  archetypes: Record<PackPixelArchetype, CharacterArchetypeMetaDto>;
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

export interface CharacterCatalogFetchResult {
  sourceUrl: string;
  fetchedAtMs: number;
  entries: CharacterCatalogEntryDto[];
  offlineFallback: boolean;
  warning?: string | null;
}

export interface InstalledCharacterPackDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: CharacterPackCategory;
  tags: string[];
  frameWidth: number;
  frameHeight: number;
  frames: number;
  fps: number;
  specialFrames?: number | null;
  specialFps?: number | null;
  archetypes: Record<PackPixelArchetype, CharacterArchetypeMetaDto>;
  swatches: string[];
  diskSizeBytes: number;
  sha256: string;
  installedAtMs: number;
}

export interface InstalledCharacterPackManifestDto {
  id: string;
  manifest: KiteCharacterPackManifestDto;
  diskSizeBytes: number;
}

export interface UninstallCharacterPackResultDto {
  id: string;
  removed: boolean;
  revertedToDefault: boolean;
}

/**
 * Resolves an installed character pack's sprite relative path (e.g. `sprites/coordinator-working.png`)
 * to a fast, cache-friendly `kite-char-pack` URI served directly from `%APPDATA%/Kite Code/characters/<id>/`.
 */
export function resolveCharacterPackSpriteUrl(
  packId: string,
  relativePath: string,
  versionTag?: string,
): string {
  const cleanRel = relativePath.replace(/^\/+/, '');
  const rawPath = `${packId}/${cleanRel}`;
  const query = versionTag ? `?v=${encodeURIComponent(versionTag)}` : '';
  if (isTauriEnvironment()) {
    try {
      return `${convertFileSrc(rawPath, 'kite-char-pack')}${query}`;
    } catch {
      // Fall through to protocol URL fallback.
    }
  }
  return `http://kite-char-pack.localhost/${rawPath}${query}`;
}

export async function listCharacterPackCatalog(
  catalogUrl?: string | null,
): Promise<CharacterCatalogFetchResult> {
  if (!isTauriEnvironment()) {
    return {
      sourceUrl: catalogUrl?.trim() || 'offline',
      fetchedAtMs: Date.now(),
      entries: [],
      offlineFallback: true,
      warning: 'Character Pack Gallery requires the desktop runtime.',
    };
  }
  return invokeFlatCommand<CharacterCatalogFetchResult>('list_character_pack_catalog', {
    catalogUrl: catalogUrl ?? null,
  });
}

export async function listInstalledCharacterPacks(): Promise<InstalledCharacterPackDto[]> {
  if (!isTauriEnvironment()) return [];
  return invokeFlatCommand<InstalledCharacterPackDto[]>('list_installed_character_packs');
}

export async function installCharacterPack(
  id: string,
  catalogUrl?: string | null,
): Promise<InstalledCharacterPackDto> {
  return invokeFlatCommand<InstalledCharacterPackDto>('install_character_pack', {
    id,
    catalogUrl: catalogUrl ?? null,
  });
}

export async function uninstallCharacterPack(
  id: string,
  activePackId?: string | null,
): Promise<UninstallCharacterPackResultDto> {
  return invokeFlatCommand<UninstallCharacterPackResultDto>('uninstall_character_pack', {
    id,
    activePackId: activePackId ?? null,
  });
}

export async function sideloadLocalCharacterPack(
  folderPath: string,
): Promise<InstalledCharacterPackDto> {
  return invokeFlatCommand<InstalledCharacterPackDto>('sideload_local_character_pack', {
    folderPath,
  });
}

export async function readInstalledCharacterPack(
  id: string,
): Promise<InstalledCharacterPackManifestDto> {
  return invokeFlatCommand<InstalledCharacterPackManifestDto>('read_installed_character_pack', {
    id,
  });
}
