import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppTemplate } from '../../app/useAppTemplate';
import {
  installTemplatePack,
  listInstalledTemplates,
  listTemplateCatalog,
  loadInstalledTemplateForRuntime,
  setActiveTemplateId,
  uninstallTemplatePack,
  type InstalledTemplateDto,
  type TemplateCatalogEntryDto,
  type TemplateCatalogFetchResult,
} from '../../../lib/ipc/templateCatalog';
import {
  hydrateInstalledModsIntoRegistry,
  installModPack,
  listInstalledMods,
  listModCatalog,
  loadInstalledModForRuntime,
  uninstallModPack,
  type InstalledModDto,
  type ModCatalogEntryDto,
  type ModCatalogFetchResult,
} from '../../../lib/ipc/modCatalog';
import {
  installCharacterPack,
  listCharacterPackCatalog,
  readInstalledCharacterPack,
  sideloadLocalCharacterPack,
  uninstallCharacterPack,
  type CharacterCatalogEntryDto,
  type CharacterCatalogFetchResult,
} from '../../../lib/ipc/characterPackCatalog';
import {
  hydrateInstalledCharacterPacks,
  registerInstalledCharacterPackRuntime,
  unregisterInstalledCharacterPackRuntime,
  useInstalledCharacterPacks,
} from '../../../lib/pack/characterPackRegistry';
import {
  installWallpaperPack,
  listWallpaperCatalog,
  sideloadLocalWallpaperPack,
  uninstallWallpaperPack,
  type WallpaperCatalogEntryDto,
  type WallpaperCatalogFetchResult,
} from '../../../lib/ipc/wallpaperCatalog';
import {
  applyBackdropPresetGlobally,
  hydrateInstalledWallpapers,
  registerInstalledWallpaperRuntime,
  unregisterInstalledWallpaperRuntime,
  useInstalledWallpapers,
} from '../../../lib/theme/wallpaperRegistry';
import { readThemeCustomizations } from '../../../lib/themeCustomizations';
import {
  readStoredPackPixelPreset,
  writeStoredPackPixelPreset,
} from '../../../lib/pack/packPixelPack';
import {
  getRegisteredModById,
  registerInstalledMod,
  unregisterInstalledMod,
} from '../../../lib/mods/modRegistry';
import { useRegionMods } from '../../../lib/mods/useRegionMods';
import type { ModRegion } from '../../../lib/mods/modTypes';
import {
  DEFAULT_KITE_TEMPLATE,
  type KiteTemplateManifest,
} from '../../../lib/templates/templateSchema';
import {
  clearScopedLayoutBinding,
  setScopedLayoutBinding,
} from '../../../lib/templates/templateRuntime';
import { useLayoutScopeBindings } from '../../../lib/templates/useSurfaceSlot';
import { normalizeWorkMode, readSavedWorkMode } from '../../../lib/kitePrefs';
import {
  applyLayoutThemeDefaults,
  readWorkspaceContextInfo,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
} from '../settings/TemplateMarketplaceCards';
import {
  buildGalleryQuickPreviewItems,
  type QuickPreviewState,
} from '../settings/buildGalleryQuickPreviewItems';
import { clearGalleryPreviewImageCache } from '../settings/useGalleryPreviewImage';
import { dispatchSettingsPreviewHud } from '../settings/LayoutPreviewHud';
import type { GalleryPillar, GallerySubTab } from '../settings/ModGalleryToolbar';

const DEFAULT_OPT_INS: LayoutApplyOptIns = {
  applyRecommendedMods: false,
  applyThemeDefaults: false,
};

function patchCatalogInstallState<
  T extends { id: string; installed: boolean; installedVersion?: string | null; updateAvailable: boolean },
>(entries: T[], id: string, installed: boolean, version: string | null): T[] {
  return entries.map((item) =>
    item.id === id ? { ...item, installed, installedVersion: version, updateAvailable: false } : item
  );
}

export interface UseGalleryMarketplaceStateOptions {
  initialPillar?: GalleryPillar;
  initialSubTab?: GallerySubTab;
  eagerCatalogs?: boolean;
  onStartLivePreview?: () => void;
}

export function useGalleryMarketplaceState(options: UseGalleryMarketplaceStateOptions = {}) {
  const {
    initialPillar = 'layouts',
    initialSubTab = 'gallery',
    eagerCatalogs = true,
    onStartLivePreview,
  } = options;

  const {
    activeTemplate,
    activeTemplateId,
    isPreviewing,
    previewTemplateManifest,
    applyTemplate,
    startPreview,
    commitPreview,
    revertPreview,
    resetToDefault,
    fallbackNotice,
    clearFallbackNotice,
  } = useAppTemplate({
    loadInstalledManifest: loadInstalledTemplateForRuntime,
    persistActiveTemplateId: async (id) => {
      await setActiveTemplateId(id);
    },
  });

  const {
    availableMods,
    enabledMods,
    isEnabled: isModEnabled,
    getAssignedRegion: getModRegion,
    enable: enableRegionMod,
    disable: disableRegionMod,
    toggle: toggleRegionMod,
    setRegion: setModRegion,
  } = useRegionMods();

  const scopeBindings = useLayoutScopeBindings();
  const [selectedScope, setSelectedScope] = useState<SelectedLayoutScope>('global');
  const workspaceContext = useMemo(() => readWorkspaceContextInfo(), []);

  const [pillar, setPillar] = useState<GalleryPillar>(initialPillar);
  const [subTabByPillar, setSubTabByPillar] = useState<Record<GalleryPillar, GallerySubTab>>({
    plugins: initialSubTab,
    layouts: initialSubTab,
    mods: initialSubTab,
    characters: initialSubTab,
    wallpapers: initialSubTab,
  });
  const subTab = subTabByPillar[pillar];

  const [installedLayouts, setInstalledLayouts] = useState<InstalledTemplateDto[]>([]);
  const [installedLayoutsLoading, setInstalledLayoutsLoading] = useState<boolean>(true);
  const [loadedManifestsById, setLoadedManifestsById] = useState<Record<string, KiteTemplateManifest>>({});
  const [optInsByLayoutId, setOptInsByLayoutId] = useState<Record<string, LayoutApplyOptIns>>({});
  const [layoutCatalog, setLayoutCatalog] = useState<TemplateCatalogFetchResult | null>(null);
  const [layoutCatalogLoading, setLayoutCatalogLoading] = useState<boolean>(false);

  const [installedModsDto, setInstalledModsDto] = useState<InstalledModDto[]>([]);
  const [installedModsLoading, setInstalledModsLoading] = useState<boolean>(false);
  const [modCatalog, setModCatalog] = useState<ModCatalogFetchResult | null>(null);
  const [modCatalogLoading, setModCatalogLoading] = useState<boolean>(false);
  const modsHydratedRef = useRef<boolean>(false);

  const installedCharacterRuntimes = useInstalledCharacterPacks();
  const [installedCharactersLoading, setInstalledCharactersLoading] = useState<boolean>(false);
  const [characterCatalog, setCharacterCatalog] = useState<CharacterCatalogFetchResult | null>(null);
  const [characterCatalogLoading, setCharacterCatalogLoading] = useState<boolean>(false);
  const charactersHydratedRef = useRef<boolean>(false);

  const installedWallpaperRuntimes = useInstalledWallpapers();
  const [installedWallpapersLoading, setInstalledWallpapersLoading] = useState<boolean>(false);
  const [wallpaperCatalog, setWallpaperCatalog] = useState<WallpaperCatalogFetchResult | null>(null);
  const [wallpaperCatalogLoading, setWallpaperCatalogLoading] = useState<boolean>(false);
  const wallpapersHydratedRef = useRef<boolean>(false);

  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [quickPreview, setQuickPreview] = useState<QuickPreviewState | null>(null);

  const refreshInstalledLayouts = useCallback(async () => {
    setInstalledLayoutsLoading(true);
    try {
      const list = await listInstalledTemplates();
      setInstalledLayouts(Array.isArray(list) ? list : []);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'No se pudieron listar los layouts instalados.'
      );
    } finally {
      setInstalledLayoutsLoading(false);
    }
  }, []);

  const refreshInstalledMods = useCallback(async () => {
    setInstalledModsLoading(true);
    try {
      const [list] = await Promise.all([listInstalledMods(), hydrateInstalledModsIntoRegistry()]);
      setInstalledModsDto(Array.isArray(list) ? list : []);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'No se pudieron cargar los mods instalados.'
      );
    } finally {
      setInstalledModsLoading(false);
    }
  }, []);

  const loadLayoutCatalog = useCallback(async () => {
    setLayoutCatalogLoading(true);
    setActionError(null);
    setFailedImages({});
    try {
      setLayoutCatalog(await listTemplateCatalog());
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'No se pudo consultar el catálogo de layouts.'
      );
    } finally {
      setLayoutCatalogLoading(false);
    }
  }, []);

  const loadModCatalog = useCallback(async () => {
    setModCatalogLoading(true);
    setActionError(null);
    try {
      setModCatalog(await listModCatalog());
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'No se pudo consultar el catálogo de mods.'
      );
    } finally {
      setModCatalogLoading(false);
    }
  }, []);

  const refreshInstalledCharacters = useCallback(async () => {
    setInstalledCharactersLoading(true);
    try {
      await hydrateInstalledCharacterPacks(true);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not load installed character packs.'
      );
    } finally {
      setInstalledCharactersLoading(false);
    }
  }, []);

  const loadCharacterCatalog = useCallback(async () => {
    setCharacterCatalogLoading(true);
    setActionError(null);
    try {
      setCharacterCatalog(await listCharacterPackCatalog());
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not fetch the character packs catalog.'
      );
    } finally {
      setCharacterCatalogLoading(false);
    }
  }, []);

  const refreshInstalledWallpapers = useCallback(async () => {
    setInstalledWallpapersLoading(true);
    try {
      await hydrateInstalledWallpapers(true);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not load installed wallpapers.'
      );
    } finally {
      setInstalledWallpapersLoading(false);
    }
  }, []);

  const loadWallpaperCatalog = useCallback(async () => {
    setWallpaperCatalogLoading(true);
    setActionError(null);
    try {
      setWallpaperCatalog(await listWallpaperCatalog());
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not fetch the wallpapers catalog.'
      );
    } finally {
      setWallpaperCatalogLoading(false);
    }
  }, []);

  const ensureModsHydrated = useCallback(() => {
    if (modsHydratedRef.current) return;
    modsHydratedRef.current = true;
    void refreshInstalledMods();
  }, [refreshInstalledMods]);

  const ensureCharactersHydrated = useCallback(() => {
    if (charactersHydratedRef.current) return;
    charactersHydratedRef.current = true;
    void refreshInstalledCharacters();
  }, [refreshInstalledCharacters]);

  const ensureWallpapersHydrated = useCallback(() => {
    if (wallpapersHydratedRef.current) return;
    wallpapersHydratedRef.current = true;
    void refreshInstalledWallpapers();
  }, [refreshInstalledWallpapers]);

  useEffect(() => {
    void refreshInstalledLayouts();
    ensureModsHydrated();
    ensureCharactersHydrated();
    ensureWallpapersHydrated();
    if (eagerCatalogs) {
      void loadLayoutCatalog();
      void loadModCatalog();
      void loadCharacterCatalog();
      void loadWallpaperCatalog();
    }
    // Initial hydration on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const missingIds = installedLayouts
      .map((item) => item.id)
      .filter((id) => id !== DEFAULT_KITE_TEMPLATE.id && !loadedManifestsById[id]);
    if (missingIds.length === 0) return;

    let cancelled = false;
    void (async () => {
      const results = await Promise.all(
        missingIds.map(async (id) => {
          try {
            const manifest = await loadInstalledTemplateForRuntime(id);
            return manifest ? ([id, manifest] as const) : null;
          } catch {
            return null;
          }
        })
      );
      if (cancelled) return;
      const updates: Record<string, KiteTemplateManifest> = {};
      for (const entry of results) {
        if (entry) updates[entry[0]] = entry[1];
      }
      if (Object.keys(updates).length > 0) {
        setLoadedManifestsById((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [installedLayouts, loadedManifestsById]);

  const manifestById = useMemo(() => {
    const map = new Map<string, KiteTemplateManifest>(Object.entries(loadedManifestsById));
    if (activeTemplate.id !== DEFAULT_KITE_TEMPLATE.id) map.set(activeTemplate.id, activeTemplate);
    if (previewTemplateManifest) map.set(previewTemplateManifest.id, previewTemplateManifest);
    return map;
  }, [loadedManifestsById, activeTemplate, previewTemplateManifest]);

  const getOptInsForLayout = useCallback(
    (layoutId: string): LayoutApplyOptIns => optInsByLayoutId[layoutId] ?? DEFAULT_OPT_INS,
    [optInsByLayoutId]
  );

  const setOptInsForLayout = useCallback((layoutId: string, next: LayoutApplyOptIns) => {
    setOptInsByLayoutId((prev) => ({ ...prev, [layoutId]: next }));
  }, []);

  const layoutCatalogById = useMemo(
    () => new Map((layoutCatalog?.entries ?? []).map((entry) => [entry.id, entry])),
    [layoutCatalog]
  );
  const modCatalogById = useMemo(
    () => new Map((modCatalog?.entries ?? []).map((entry) => [entry.id, entry])),
    [modCatalog]
  );
  const installedModSizeById = useMemo(
    () => new Map(installedModsDto.map((dto) => [dto.id, dto.diskSizeBytes || 0])),
    [installedModsDto]
  );
  const totalInstalledLayoutBytes = useMemo(
    () => installedLayouts.reduce((sum, item) => sum + (item.diskSizeBytes || 0), 0),
    [installedLayouts]
  );
  const totalInstalledModBytes = useMemo(
    () => installedModsDto.reduce((sum, item) => sum + (item.diskSizeBytes || 0), 0),
    [installedModsDto]
  );
  const totalInstalledCharacterBytes = useMemo(
    () =>
      installedCharacterRuntimes.reduce((sum, item) => sum + (item.dto.diskSizeBytes || 0), 0),
    [installedCharacterRuntimes]
  );
  const characterCatalogById = useMemo(
    () => new Map((characterCatalog?.entries ?? []).map((entry) => [entry.id, entry])),
    [characterCatalog]
  );
  const totalInstalledWallpaperBytes = useMemo(
    () =>
      installedWallpaperRuntimes.reduce((sum, item) => sum + (item.dto.diskSizeBytes || 0), 0),
    [installedWallpaperRuntimes]
  );
  const wallpaperCatalogById = useMemo(
    () => new Map((wallpaperCatalog?.entries ?? []).map((entry) => [entry.id, entry])),
    [wallpaperCatalog]
  );

  const resolveLayoutName = useCallback(
    (layoutId: string): string => {
      if (layoutId === DEFAULT_KITE_TEMPLATE.id) return 'Default';
      return (
        installedLayouts.find((item) => item.id === layoutId)?.name ??
        manifestById.get(layoutId)?.name ??
        layoutCatalogById.get(layoutId)?.name ??
        layoutId
      );
    },
    [installedLayouts, manifestById, layoutCatalogById]
  );

  const isLayoutActiveForScope = useCallback(
    (id: string): boolean => {
      if (selectedScope === 'mode:code') return scopeBindings.byMode?.code === id;
      if (selectedScope === 'mode:chat') return scopeBindings.byMode?.chat === id;
      if (selectedScope === 'workspace') {
        return Boolean(
          workspaceContext.currentWorkspaceId &&
            scopeBindings.byWorkspace?.[workspaceContext.currentWorkspaceId] === id
        );
      }
      return activeTemplateId === id;
    },
    [selectedScope, scopeBindings, workspaceContext.currentWorkspaceId, activeTemplateId]
  );

  const applyCompanionsIfOptedIn = useCallback(
    async (manifest: KiteTemplateManifest | null, optIns?: LayoutApplyOptIns) => {
      if (!manifest || !optIns) return;
      if (optIns.applyRecommendedMods && manifest.layout.recommendedMods?.length) {
        if (manifest.layout.recommendedMods.some((modId) => !getRegisteredModById(modId))) {
          try {
            await hydrateInstalledModsIntoRegistry();
          } catch {
            // continue enabling already-registered mods
          }
        }
        for (const modId of manifest.layout.recommendedMods) enableRegionMod(modId);
      }
      if (optIns.applyThemeDefaults && manifest.themeDefaults) {
        applyLayoutThemeDefaults(manifest.themeDefaults);
      }
    },
    [enableRegionMod]
  );

  const persistBindingForSelectedScope = useCallback(
    (layoutId: string) => {
      if (selectedScope === 'mode:code') setScopedLayoutBinding('mode', layoutId, 'code');
      else if (selectedScope === 'mode:chat') setScopedLayoutBinding('mode', layoutId, 'chat');
      else if (selectedScope === 'workspace' && workspaceContext.currentWorkspaceId) {
        setScopedLayoutBinding('workspace', layoutId, workspaceContext.currentWorkspaceId);
      } else {
        setScopedLayoutBinding('global', layoutId);
      }
    },
    [selectedScope, workspaceContext.currentWorkspaceId]
  );

  const shouldApplyImmediatelyForScope = useCallback((): boolean => {
    if (selectedScope === 'global' || selectedScope === 'workspace') return true;
    const currentWorkMode = normalizeWorkMode(readSavedWorkMode()).workMode;
    return (
      (selectedScope === 'mode:code' && currentWorkMode === 'code') ||
      (selectedScope === 'mode:chat' && currentWorkMode === 'chat')
    );
  }, [selectedScope]);

  const handleApplyLayout = useCallback(
    async (id: string, optIns?: LayoutApplyOptIns) => {
      setBusyPackId(id);
      setActionError(null);
      try {
        let resolvedManifest = manifestById.get(id) ?? null;
        if (!resolvedManifest && id !== DEFAULT_KITE_TEMPLATE.id) {
          resolvedManifest = await loadInstalledTemplateForRuntime(id);
          if (resolvedManifest) {
            setLoadedManifestsById((prev) => ({ ...prev, [id]: resolvedManifest! }));
          }
        }
        if (shouldApplyImmediatelyForScope()) {
          const outcome = await applyTemplate(id);
          if (!outcome.ok && outcome.errors?.length) {
            setActionError(outcome.errors.join(' '));
            return;
          }
        }
        persistBindingForSelectedScope(id);
        await applyCompanionsIfOptedIn(resolvedManifest, optIns ?? getOptInsForLayout(id));
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'No se pudo aplicar el layout.');
      } finally {
        setBusyPackId(null);
      }
    },
    [
      manifestById,
      shouldApplyImmediatelyForScope,
      applyTemplate,
      persistBindingForSelectedScope,
      applyCompanionsIfOptedIn,
      getOptInsForLayout,
    ]
  );

  const handleCommitPreview = useCallback(
    async (manifestHint?: KiteTemplateManifest | null) => {
      const committed = await commitPreview();
      persistBindingForSelectedScope(committed.id);
      const manifest = manifestHint ?? manifestById.get(committed.id) ?? committed;
      await applyCompanionsIfOptedIn(manifest, getOptInsForLayout(committed.id));
      dispatchSettingsPreviewHud({ active: false });
    },
    [commitPreview, persistBindingForSelectedScope, manifestById, applyCompanionsIfOptedIn, getOptInsForLayout]
  );

  const handleRevertPreview = useCallback(() => {
    revertPreview();
    dispatchSettingsPreviewHud({ active: false });
  }, [revertPreview]);

  const launchPreviewWithHud = useCallback(
    (manifest: KiteTemplateManifest): { ok: boolean; errors?: string[] } => {
      const res = startPreview(manifest);
      if (res.ok) {
        setLoadedManifestsById((prev) => ({ ...prev, [manifest.id]: manifest }));
        dispatchSettingsPreviewHud({
          active: true,
          layoutId: manifest.id,
          layoutName: manifest.name,
          onConfirm: () => handleCommitPreview(manifest),
          onRevert: handleRevertPreview,
        });
        onStartLivePreview?.();
      }
      return res;
    },
    [startPreview, handleCommitPreview, handleRevertPreview, onStartLivePreview]
  );

  const handlePreviewInstalledLayout = useCallback(
    async (id: string, name: string) => {
      setBusyPackId(id);
      setActionError(null);
      try {
        const manifest = await loadInstalledTemplateForRuntime(id);
        if (!manifest) {
          setActionError(`No se pudo cargar el manifiesto válido para "${name}".`);
          return;
        }
        const res = launchPreviewWithHud(manifest);
        if (!res.ok) {
          setActionError(res.errors?.join(' ') ?? 'El layout no superó la validación de diseño.');
        }
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'No se pudo iniciar la vista previa del layout.'
        );
      } finally {
        setBusyPackId(null);
      }
    },
    [launchPreviewWithHud]
  );

  const handleInstallLayout = useCallback(
    async (entry: TemplateCatalogEntryDto, previewAfter: boolean) => {
      setBusyPackId(entry.id);
      setActionError(null);
      try {
        const dto = await installTemplatePack(entry.id);
        setInstalledLayouts((prev) => [...prev.filter((i) => i.id !== dto.id), dto]);
        setLayoutCatalog((prev) =>
          prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, dto.id, true, dto.version) } : prev
        );
        if (previewAfter) {
          const manifest = await loadInstalledTemplateForRuntime(dto.id);
          if (!manifest) {
            setActionError(`Paquete "${dto.name}" instalado, pero no se pudo cargar para vista previa.`);
            return;
          }
          const previewRes = launchPreviewWithHud(manifest);
          if (!previewRes.ok) {
            setActionError(previewRes.errors?.join(' ') ?? 'El paquete instalado no superó la validación.');
          }
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : `No se pudo descargar "${entry.name}".`);
      } finally {
        setBusyPackId(null);
      }
    },
    [launchPreviewWithHud]
  );

  const handleUninstallLayout = useCallback(
    async (id: string) => {
      setBusyPackId(id);
      setActionError(null);
      try {
        const res = await uninstallTemplatePack(id);
        setInstalledLayouts((prev) => prev.filter((item) => item.id !== id));
        setLoadedManifestsById((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setLayoutCatalog((prev) =>
          prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, id, false, null) } : prev
        );
        if (scopeBindings.byMode?.code === id) clearScopedLayoutBinding('mode', 'code');
        if (scopeBindings.byMode?.chat === id) clearScopedLayoutBinding('mode', 'chat');
        for (const [wsId, boundId] of Object.entries(scopeBindings.byWorkspace ?? {})) {
          if (boundId === id) clearScopedLayoutBinding('workspace', wsId);
        }
        if (res.revertedToDefault || activeTemplateId === id) {
          await resetToDefault();
          setScopedLayoutBinding('global', DEFAULT_KITE_TEMPLATE.id);
        }
        if (isPreviewing && previewTemplateManifest?.id === id) {
          handleRevertPreview();
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'No se pudo desinstalar el layout.');
      } finally {
        setBusyPackId(null);
      }
    },
    [
      scopeBindings,
      activeTemplateId,
      resetToDefault,
      isPreviewing,
      previewTemplateManifest,
      handleRevertPreview,
    ]
  );

  const handleCleanupLegacyLayouts = useCallback(
    async (ids: string[]) => {
      for (const id of ids) {
        await handleUninstallLayout(id);
      }
    },
    [handleUninstallLayout]
  );

  const handleInstallMod = useCallback(
    async (entry: ModCatalogEntryDto, enableAfter: boolean) => {
      setBusyPackId(entry.id);
      setActionError(null);
      try {
        const dto = await installModPack(entry.id);
        setInstalledModsDto((prev) => [...prev.filter((i) => i.id !== dto.id), dto]);
        setModCatalog((prev) =>
          prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, dto.id, true, dto.version) } : prev
        );
        const manifest = await loadInstalledModForRuntime(dto.id);
        if (manifest) {
          registerInstalledMod(manifest);
          if (enableAfter) enableRegionMod(manifest.id);
        } else {
          setActionError(`El mod "${dto.name}" se instaló pero su manifiesto no superó la validación.`);
        }
      } catch (err) {
        setActionError(err instanceof Error ? err.message : `No se pudo instalar el mod "${entry.name}".`);
      } finally {
        setBusyPackId(null);
      }
    },
    [enableRegionMod]
  );

  const handleUninstallMod = useCallback(
    async (id: string) => {
      setBusyPackId(id);
      setActionError(null);
      try {
        disableRegionMod(id);
        unregisterInstalledMod(id);
        await uninstallModPack(id);
        setInstalledModsDto((prev) => prev.filter((item) => item.id !== id));
        setModCatalog((prev) =>
          prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, id, false, null) } : prev
        );
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'No se pudo desinstalar el mod.');
      } finally {
        setBusyPackId(null);
      }
    },
    [disableRegionMod]
  );

  const handleInstallCharacterPack = useCallback(
    async (entry: CharacterCatalogEntryDto, activateAfter: boolean) => {
      setBusyPackId(entry.id);
      setActionError(null);
      try {
        const installedDto = await installCharacterPack(entry.id);
        const manifestDto = await readInstalledCharacterPack(entry.id);
        registerInstalledCharacterPackRuntime(installedDto, manifestDto.manifest);
        setCharacterCatalog((prev) =>
          prev
            ? {
                ...prev,
                entries: patchCatalogInstallState(prev.entries, entry.id, true, installedDto.version),
              }
            : prev
        );
        if (activateAfter) {
          writeStoredPackPixelPreset(entry.id);
        }
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : `Could not install character pack '${entry.name}'.`
        );
      } finally {
        setBusyPackId(null);
      }
    },
    []
  );

  const handleUninstallCharacterPack = useCallback(async (id: string) => {
    setBusyPackId(id);
    setActionError(null);
    try {
      const activeId = readStoredPackPixelPreset();
      await uninstallCharacterPack(id, activeId);
      unregisterInstalledCharacterPackRuntime(id);
      setCharacterCatalog((prev) =>
        prev
          ? {
              ...prev,
              entries: patchCatalogInstallState(prev.entries, id, false, null),
            }
          : prev
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not uninstall character pack '${id}'.`
      );
    } finally {
      setBusyPackId(null);
    }
  }, []);

  const handleSideloadCharacterPack = useCallback(async (folderPath: string) => {
    setBusyPackId('__sideload__');
    setActionError(null);
    try {
      const installedDto = await sideloadLocalCharacterPack(folderPath);
      const manifestDto = await readInstalledCharacterPack(installedDto.id);
      registerInstalledCharacterPackRuntime(installedDto, manifestDto.manifest);
      writeStoredPackPixelPreset(installedDto.id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not sideload local character pack.'
      );
    } finally {
      setBusyPackId(null);
    }
  }, []);

  const handleInstallWallpaper = useCallback(
    async (entry: WallpaperCatalogEntryDto, activateAfter: boolean) => {
      setBusyPackId(entry.id);
      setActionError(null);
      try {
        const installedDto = await installWallpaperPack(entry.id);
        registerInstalledWallpaperRuntime(installedDto);
        setWallpaperCatalog((prev) =>
          prev
            ? {
                ...prev,
                entries: patchCatalogInstallState(prev.entries, entry.id, true, installedDto.version),
              }
            : prev
        );
        if (activateAfter) {
          applyBackdropPresetGlobally(entry.id);
        }
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : `Could not install wallpaper '${entry.name}'.`
        );
      } finally {
        setBusyPackId(null);
      }
    },
    []
  );

  const handleUninstallWallpaper = useCallback(async (id: string) => {
    setBusyPackId(id);
    setActionError(null);
    try {
      const activeBackdrop = readThemeCustomizations().backdrop.preset;
      await uninstallWallpaperPack(id, activeBackdrop);
      unregisterInstalledWallpaperRuntime(id);
      setWallpaperCatalog((prev) =>
        prev
          ? {
              ...prev,
              entries: patchCatalogInstallState(prev.entries, id, false, null),
            }
          : prev
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not uninstall wallpaper '${id}'.`
      );
    } finally {
      setBusyPackId(null);
    }
  }, []);

  const handleSideloadWallpaper = useCallback(async (folderPath: string) => {
    setBusyPackId('__sideload_wall__');
    setActionError(null);
    try {
      const installedDto = await sideloadLocalWallpaperPack(folderPath);
      registerInstalledWallpaperRuntime(installedDto);
      applyBackdropPresetGlobally(installedDto.id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not sideload local wallpaper.'
      );
    } finally {
      setBusyPackId(null);
    }
  }, []);

  const handleSelectPillar = useCallback(
    (next: GalleryPillar) => {
      setPillar(next);
      setActionError(null);
      setQuickPreview(null);
      if (next === 'plugins') {
        return;
      } else if (next === 'mods') {
        ensureModsHydrated();
        if (modCatalog === null && !modCatalogLoading) void loadModCatalog();
      } else if (next === 'characters') {
        ensureCharactersHydrated();
        if (characterCatalog === null && !characterCatalogLoading) void loadCharacterCatalog();
      } else if (next === 'wallpapers') {
        ensureWallpapersHydrated();
        if (wallpaperCatalog === null && !wallpaperCatalogLoading) void loadWallpaperCatalog();
      } else if (layoutCatalog === null && !layoutCatalogLoading) {
        void loadLayoutCatalog();
      }
    },
    [
      ensureModsHydrated,
      modCatalog,
      modCatalogLoading,
      loadModCatalog,
      ensureCharactersHydrated,
      characterCatalog,
      characterCatalogLoading,
      loadCharacterCatalog,
      ensureWallpapersHydrated,
      wallpaperCatalog,
      wallpaperCatalogLoading,
      loadWallpaperCatalog,
      layoutCatalog,
      layoutCatalogLoading,
      loadLayoutCatalog,
    ]
  );

  const handleSelectSubTab = useCallback(
    (next: GallerySubTab) => {
      setSubTabByPillar((prev) => ({ ...prev, [pillar]: next }));
      setQuickPreview(null);
      if (pillar === 'layouts' && next === 'gallery' && layoutCatalog === null && !layoutCatalogLoading) {
        void loadLayoutCatalog();
      } else if (pillar === 'mods') {
        ensureModsHydrated();
        if (next === 'gallery' && modCatalog === null && !modCatalogLoading) void loadModCatalog();
      } else if (pillar === 'characters') {
        ensureCharactersHydrated();
        if (next === 'gallery' && characterCatalog === null && !characterCatalogLoading) {
          void loadCharacterCatalog();
        }
      } else if (pillar === 'wallpapers') {
        ensureWallpapersHydrated();
        if (next === 'gallery' && wallpaperCatalog === null && !wallpaperCatalogLoading) {
          void loadWallpaperCatalog();
        }
      }
    },
    [
      pillar,
      layoutCatalog,
      layoutCatalogLoading,
      loadLayoutCatalog,
      ensureModsHydrated,
      modCatalog,
      modCatalogLoading,
      loadModCatalog,
      ensureCharactersHydrated,
      characterCatalog,
      characterCatalogLoading,
      loadCharacterCatalog,
      ensureWallpapersHydrated,
      wallpaperCatalog,
      wallpaperCatalogLoading,
      loadWallpaperCatalog,
    ]
  );

  const handleRefreshAll = useCallback(() => {
    setActionError(null);
    setFailedImages({});
    clearGalleryPreviewImageCache();
    if (pillar === 'plugins') {
      return;
    } else if (pillar === 'layouts') {
      void refreshInstalledLayouts();
      void loadLayoutCatalog();
    } else if (pillar === 'characters') {
      charactersHydratedRef.current = true;
      void refreshInstalledCharacters();
      void loadCharacterCatalog();
    } else if (pillar === 'wallpapers') {
      wallpapersHydratedRef.current = true;
      void refreshInstalledWallpapers();
      void loadWallpaperCatalog();
    } else {
      modsHydratedRef.current = true;
      void refreshInstalledMods();
      void loadModCatalog();
    }
  }, [
    pillar,
    refreshInstalledLayouts,
    loadLayoutCatalog,
    refreshInstalledCharacters,
    loadCharacterCatalog,
    refreshInstalledWallpapers,
    loadWallpaperCatalog,
    refreshInstalledMods,
    loadModCatalog,
  ]);

  const markImageFailed = useCallback((id: string) => {
    setFailedImages((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  }, []);

  const openQuickPreview = useCallback(
    (source: QuickPreviewState['source'], orderedIds: string[], activeId: string) => {
      if (orderedIds.length === 0) return;
      const resolvedId = orderedIds.includes(activeId) ? activeId : orderedIds[0];
      setQuickPreview({ source, orderedIds, activeId: resolvedId });
    },
    []
  );

  const quickPreviewItems = useMemo(
    () =>
      buildGalleryQuickPreviewItems({
        quickPreview,
        installedLayouts,
        layoutCatalog,
        layoutCatalogById,
        manifestById,
        isLayoutActiveForScope,
        availableMods,
        modCatalogById,
        installedModSizeById,
        isModEnabled,
      }),
    [
      quickPreview,
      installedLayouts,
      layoutCatalog,
      layoutCatalogById,
      manifestById,
      isLayoutActiveForScope,
      availableMods,
      modCatalogById,
      installedModSizeById,
      isModEnabled,
    ]
  );

  const handleModSideloaded = useCallback(() => {
    modsHydratedRef.current = true;
    void refreshInstalledMods();
  }, [refreshInstalledMods]);

  return {
    activeTemplate,
    activeTemplateId,
    isPreviewing,
    previewTemplateManifest,
    fallbackNotice,
    clearFallbackNotice,
    availableMods,
    enabledMods,
    isModEnabled,
    getModRegion,
    toggleRegionMod,
    setModRegion: (id: string, region: ModRegion) => setModRegion(id, region),
    scopeBindings,
    selectedScope,
    setSelectedScope,
    workspaceContext,
    pillar,
    setPillar: handleSelectPillar,
    subTab,
    subTabByPillar,
    setSubTab: handleSelectSubTab,
    setSubTabDirect: setSubTabByPillar,
    installedLayouts,
    installedLayoutsLoading,
    manifestById,
    getOptInsForLayout,
    setOptInsForLayout,
    layoutCatalog,
    layoutCatalogLoading,
    layoutCatalogById,
    installedModsDto,
    installedModsLoading,
    modCatalog,
    modCatalogLoading,
    modCatalogById,
    installedModSizeById,
    installedCharacterRuntimes,
    installedCharactersLoading,
    characterCatalog,
    characterCatalogLoading,
    characterCatalogById,
    installedWallpaperRuntimes,
    installedWallpapersLoading,
    wallpaperCatalog,
    wallpaperCatalogLoading,
    wallpaperCatalogById,
    totalInstalledLayoutBytes,
    totalInstalledModBytes,
    totalInstalledCharacterBytes,
    totalInstalledWallpaperBytes,
    busyPackId,
    actionError,
    setActionError,
    failedImages,
    markImageFailed,
    quickPreview,
    setQuickPreview,
    quickPreviewItems,
    openQuickPreview,
    resolveLayoutName,
    isLayoutActiveForScope,
    handleApplyLayout,
    handleCommitPreview,
    handleRevertPreview,
    handlePreviewInstalledLayout,
    handleInstallLayout,
    handleUninstallLayout,
    handleCleanupLegacyLayouts,
    handleInstallMod,
    handleUninstallMod,
    handleInstallCharacterPack,
    handleUninstallCharacterPack,
    handleSideloadCharacterPack,
    handleInstallWallpaper,
    handleUninstallWallpaper,
    handleSideloadWallpaper,
    handleRefreshAll,
    handleModSideloaded,
  };
}
