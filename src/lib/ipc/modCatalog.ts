import { invokeFlatCommand, isTauriEnvironment } from './core';
import { replaceInstalledMods } from '../mods/modRegistry';
import { validateModManifest } from '../mods/modSchema';
import type {
  GalleryPreviewImagesMap,
  KiteModManifest,
  ModCategory,
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModIconName,
  ModRegion,
  ModRuntimeKind,
} from '../mods/modTypes';

export type ModPackKind = 'manifest' | 'zip';

export interface ModCatalogEntryDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  minKiteVersion?: string | null;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: ModRegion[];
  defaultRegion: ModRegion;
  allowedSlots?: ModExtensionSlot[];
  defaultSlots?: ModExtensionSlot[];
  dataSources: ModDataSource[];
  dataSlices?: ModDataSliceKey[];
  tags: string[];
  packKind: ModPackKind;
  downloadUrl: string;
  downloadSizeBytes: number;
  sha256: string;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
}

export interface ModCatalogFetchResult {
  sourceUrl: string;
  fetchedAtMs: number;
  entries: ModCatalogEntryDto[];
  offlineFallback: boolean;
  warning?: string | null;
}

export interface InstalledModDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  minKiteVersion?: string | null;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: ModRegion[];
  defaultRegion: ModRegion;
  allowedSlots?: ModExtensionSlot[];
  defaultSlots?: ModExtensionSlot[];
  dataSources: ModDataSource[];
  dataSlices?: ModDataSliceKey[];
  tags: string[];
  diskSizeBytes: number;
  sha256: string;
  installedAtMs: number;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
}

export interface InstalledModManifestDto {
  id: string;
  manifest: unknown;
  diskSizeBytes: number;
}

export interface UninstallModResultDto {
  id: string;
  removed: boolean;
}

export interface InstalledModWarningDto {
  dirName: string;
  reason: string;
}

export interface InstalledModsInventoryDto {
  mods: InstalledModDto[];
  warnings: InstalledModWarningDto[];
}

export interface ModStateDto {
  modId: string;
  workspaceId?: string | null;
  values: Record<string, unknown>;
  updatedAtMs: number;
}

export interface DeleteModStateResultDto {
  modId: string;
  workspaceId?: string | null;
  removed: boolean;
}

/**
 * Re-validates a backend-loaded mod manifest DTO against Kite's strict
 * frontend KiteModManifest v1 trust boundary (defense in depth).
 */
export function normalizeBackendModManifest(
  dto: InstalledModManifestDto
): KiteModManifest | null {
  if (!dto || !dto.manifest) return null;
  const validation = validateModManifest(dto.manifest, dto.diskSizeBytes);
  return validation.ok ? validation.manifest : null;
}

export async function listModCatalog(catalogUrl?: string | null): Promise<ModCatalogFetchResult> {
  if (!isTauriEnvironment()) {
    return {
      sourceUrl: catalogUrl?.trim() || 'offline',
      fetchedAtMs: Date.now(),
      entries: [],
      offlineFallback: true,
      warning: 'Region Mod Gallery requires the desktop runtime.',
    };
  }
  return invokeFlatCommand<ModCatalogFetchResult>('list_mod_catalog', {
    catalogUrl: catalogUrl ?? null,
  });
}

export async function listInstalledMods(): Promise<InstalledModDto[]> {
  if (!isTauriEnvironment()) return [];
  return invokeFlatCommand<InstalledModDto[]>('list_installed_mods');
}

export async function listInstalledModsWithWarnings(): Promise<InstalledModsInventoryDto> {
  if (!isTauriEnvironment()) {
    return { mods: [], warnings: [] };
  }
  return invokeFlatCommand<InstalledModsInventoryDto>('list_installed_mods_with_warnings');
}

export async function installModPack(
  id: string,
  catalogUrl?: string | null
): Promise<InstalledModDto> {
  return invokeFlatCommand<InstalledModDto>('install_mod_pack', {
    id,
    catalogUrl: catalogUrl ?? null,
  });
}

export async function uninstallModPack(id: string): Promise<UninstallModResultDto> {
  return invokeFlatCommand<UninstallModResultDto>('uninstall_mod_pack', { id });
}

export async function readInstalledModManifest(id: string): Promise<InstalledModManifestDto> {
  return invokeFlatCommand<InstalledModManifestDto>('read_installed_mod_manifest', { id });
}

export async function readModState(
  modId: string,
  workspaceId?: string | null
): Promise<ModStateDto> {
  if (!isTauriEnvironment()) {
    return {
      modId,
      workspaceId: workspaceId ?? null,
      values: {},
      updatedAtMs: 0,
    };
  }
  return invokeFlatCommand<ModStateDto>('read_mod_state', {
    modId,
    workspaceId: workspaceId ?? null,
  });
}

export async function writeModState(
  modId: string,
  values: Record<string, unknown>,
  workspaceId?: string | null
): Promise<ModStateDto> {
  if (!isTauriEnvironment()) {
    return {
      modId,
      workspaceId: workspaceId ?? null,
      values: { ...values },
      updatedAtMs: Date.now(),
    };
  }
  return invokeFlatCommand<ModStateDto>('write_mod_state', {
    modId,
    values,
    workspaceId: workspaceId ?? null,
  });
}

export async function deleteModState(
  modId: string,
  workspaceId?: string | null
): Promise<DeleteModStateResultDto> {
  if (!isTauriEnvironment()) {
    return {
      modId,
      workspaceId: workspaceId ?? null,
      removed: false,
    };
  }
  return invokeFlatCommand<DeleteModStateResultDto>('delete_mod_state', {
    modId,
    workspaceId: workspaceId ?? null,
  });
}

export async function sideloadLocalModPack(folderPath: string): Promise<InstalledModDto> {
  return invokeFlatCommand<InstalledModDto>('sideload_local_mod_pack', { folderPath });
}

export async function loadInstalledModForRuntime(id: string): Promise<KiteModManifest | null> {
  if (!id || !isTauriEnvironment()) return null;
  try {
    const dto = await readInstalledModManifest(id);
    return normalizeBackendModManifest(dto);
  } catch (err) {
    console.warn(`[ModCatalog] Failed loading installed mod '${id}':`, err);
    return null;
  }
}

export async function hydrateInstalledModsIntoRegistry(): Promise<KiteModManifest[]> {
  if (!isTauriEnvironment()) return [];
  const installed = await listInstalledMods();
  const loaded: Array<{ manifest: unknown; installedAtMs?: number; sha256?: string }> = [];

  for (const item of installed) {
    try {
      const dto = await readInstalledModManifest(item.id);
      loaded.push({
        manifest: dto.manifest,
        installedAtMs: item.installedAtMs,
        sha256: item.sha256,
      });
    } catch (err) {
      console.warn(`[ModCatalog] Skipping unreadable installed mod '${item.id}':`, err);
    }
  }

  const { registered } = replaceInstalledMods(loaded);
  return registered.map((entry) => entry.manifest);
}
