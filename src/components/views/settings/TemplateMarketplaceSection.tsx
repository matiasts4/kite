import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMessages, type MessageParams } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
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
import { openMarketplace } from '../../../lib/marketplaceNav';
import { AlertCircleIcon, CheckIcon, RefreshCwIcon, SparklesIcon, XIcon } from './icons';
import {
  GalleryQuickPreviewModal,
  type GalleryQuickPreviewItem,
} from './GalleryQuickPreviewModal';
import {
  LayoutScopeBar,
  applyLayoutThemeDefaults,
  formatBytes,
  readWorkspaceContextInfo,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
} from './TemplateMarketplaceCards';
import {
  buildGalleryQuickPreviewItems,
  type QuickPreviewState,
} from './buildGalleryQuickPreviewItems';
import { LayoutsPillarView } from './LayoutsPillarView';
import { dispatchSettingsPreviewHud } from './LayoutPreviewHud';
import { ModsPillarView } from './ModGalleryCards';
import {
  consumeGalleryDeepLinkHints,
  type GalleryPillar,
  type GallerySubTab,
} from './ModGalleryToolbar';
import './template-marketplace.css';
import './mod-gallery.css';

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

type ActionErrorState =
  | { key: SettingsCustomizationMessageKey; params?: MessageParams }
  | { raw: string };

export const TemplateMarketplaceSection: React.FC = () => {
  const { t } = useMessages(settingsCustomizationMessages);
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

  const [pillar, setPillar] = useState<GalleryPillar>('layouts');
  const [subTabByPillar, setSubTabByPillar] = useState<Record<GalleryPillar, GallerySubTab>>({
    plugins: 'installed',
    layouts: 'installed',
    mods: 'installed',
    characters: 'installed',
    wallpapers: 'installed',
  });
  const subTab = subTabByPillar[pillar];

  const [installedLayouts, setInstalledLayouts] = useState<InstalledTemplateDto[]>([]);
  const [installedLayoutsLoading, setInstalledLayoutsLoading] = useState<boolean>(true);
  const [loadedManifestsById, setLoadedManifestsById] = useState<
    Record<string, KiteTemplateManifest>
  >({});
  const [optInsByLayoutId, setOptInsByLayoutId] = useState<Record<string, LayoutApplyOptIns>>({});
  const [layoutCatalog, setLayoutCatalog] = useState<TemplateCatalogFetchResult | null>(null);
  const [layoutCatalogLoading, setLayoutCatalogLoading] = useState<boolean>(false);

  const [installedModsDto, setInstalledModsDto] = useState<InstalledModDto[]>([]);
  const [installedModsLoading, setInstalledModsLoading] = useState<boolean>(false);
  const [modCatalog, setModCatalog] = useState<ModCatalogFetchResult | null>(null);
  const [modCatalogLoading, setModCatalogLoading] = useState<boolean>(false);
  const modsHydratedRef = useRef<boolean>(false);

  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ActionErrorState | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [quickPreview, setQuickPreview] = useState<QuickPreviewState | null>(null);

  useEffect(() => {
    let cancelled = false;
    setInstalledLayoutsLoading(true);
    void (async () => {
      try {
        const list = await listInstalledTemplates();
        if (!cancelled) setInstalledLayouts(Array.isArray(list) ? list : []);
      } catch (err) {
        console.warn('[TemplateMarketplaceSection] Failed loading installed layouts:', err);
        if (!cancelled) {
          setActionError(
            err instanceof Error ? { raw: err.message } : { key: 'errListInstalledLayouts' }
          );
        }
      } finally {
        if (!cancelled) setInstalledLayoutsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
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
          } catch (err) {
            console.warn(`[TemplateMarketplaceSection] Failed hydrating manifest '${id}':`, err);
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

  const refreshInstalledMods = useCallback(async () => {
    setInstalledModsLoading(true);
    try {
      const [list] = await Promise.all([listInstalledMods(), hydrateInstalledModsIntoRegistry()]);
      setInstalledModsDto(Array.isArray(list) ? list : []);
    } catch (err) {
      console.warn('[TemplateMarketplaceSection] Failed loading installed mods:', err);
      setActionError(
        err instanceof Error ? { raw: err.message } : { key: 'errLoadInstalledMods' }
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
      console.warn('[TemplateMarketplaceSection] Failed fetching layout catalog:', err);
      setActionError(
        err instanceof Error ? { raw: err.message } : { key: 'errFetchLayoutCatalog' }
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
      console.warn('[TemplateMarketplaceSection] Failed fetching mod catalog:', err);
      setActionError(
        err instanceof Error ? { raw: err.message } : { key: 'errFetchModCatalog' }
      );
    } finally {
      setModCatalogLoading(false);
    }
  }, []);

  const ensureModsHydrated = useCallback(() => {
    if (modsHydratedRef.current) return;
    modsHydratedRef.current = true;
    void refreshInstalledMods();
  }, [refreshInstalledMods]);

  const applyDeepLinkHints = useCallback(() => {
    const hints = consumeGalleryDeepLinkHints();
    if (!hints.pillar && !hints.subTab) return;
    const targetPillar = hints.pillar ?? pillar;
    if (hints.pillar) setPillar(hints.pillar);
    if (hints.subTab) {
      setSubTabByPillar((prev) => ({ ...prev, [targetPillar]: hints.subTab! }));
    }
    if (targetPillar === 'mods') {
      ensureModsHydrated();
      if (hints.subTab === 'gallery') void loadModCatalog();
    } else if (hints.subTab === 'gallery') {
      void loadLayoutCatalog();
    }
  }, [ensureModsHydrated, loadLayoutCatalog, loadModCatalog, pillar]);

  useEffect(() => {
    applyDeepLinkHints();
    if (typeof window === 'undefined') return undefined;
    window.addEventListener('kite:open-settings', applyDeepLinkHints);
    return () => window.removeEventListener('kite:open-settings', applyDeepLinkHints);
    // Run on mount and subscribe for subsequent deep-link triggers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleModSideloaded = useCallback(() => {
    modsHydratedRef.current = true;
    void refreshInstalledMods();
  }, [refreshInstalledMods]);

  const handleSelectPillar = (next: GalleryPillar) => {
    setPillar(next);
    setActionError(null);
    setQuickPreview(null);
    if (next === 'mods') {
      ensureModsHydrated();
      if (subTabByPillar.mods === 'gallery' && modCatalog === null && !modCatalogLoading) {
        void loadModCatalog();
      }
    }
  };

  const handleSelectSubTab = (next: GallerySubTab) => {
    setSubTabByPillar((prev) => ({ ...prev, [pillar]: next }));
    setQuickPreview(null);
    if (pillar === 'layouts' && next === 'gallery' && layoutCatalog === null && !layoutCatalogLoading) {
      void loadLayoutCatalog();
    } else if (pillar === 'mods') {
      ensureModsHydrated();
      if (next === 'gallery' && modCatalog === null && !modCatalogLoading) void loadModCatalog();
    }
  };

  const markImageFailed = useCallback((id: string) => {
    setFailedImages((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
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
          } catch (err) {
            console.warn('[TemplateMarketplaceSection] Failed hydrating recommended mods:', err);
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

  const handleApplyLayout = async (id: string, optIns?: LayoutApplyOptIns) => {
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
          setActionError({ raw: outcome.errors.join(' ') });
          return;
        }
      }
      persistBindingForSelectedScope(id);
      await applyCompanionsIfOptedIn(resolvedManifest, optIns);
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed applying layout '${id}':`, err);
      setActionError(err instanceof Error ? { raw: err.message } : { key: 'errApplyLayout' });
    } finally {
      setBusyPackId(null);
    }
  };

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
      }
      return res;
    },
    [startPreview, handleCommitPreview, handleRevertPreview]
  );

  const handlePreviewInstalledLayout = async (id: string, name: string) => {
    setBusyPackId(id);
    setActionError(null);
    try {
      const manifest = await loadInstalledTemplateForRuntime(id);
      if (!manifest) {
        setActionError({ key: 'errInvalidLayoutManifest', params: { name } });
        return;
      }
      const res = launchPreviewWithHud(manifest);
      if (!res.ok) {
        setActionError(
          res.errors?.length ? { raw: res.errors.join(' ') } : { key: 'errLayoutValidation' }
        );
      }
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed previewing layout '${id}':`, err);
      setActionError(
        err instanceof Error ? { raw: err.message } : { key: 'errStartPreview' }
      );
    } finally {
      setBusyPackId(null);
    }
  };

  const handleInstallLayout = async (entry: TemplateCatalogEntryDto, previewAfter: boolean) => {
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
          setActionError({ key: 'errLoadPreviewAfterInstall', params: { name: dto.name } });
          return;
        }
        const previewRes = launchPreviewWithHud(manifest);
        if (!previewRes.ok) {
          setActionError(
            previewRes.errors?.length
              ? { raw: previewRes.errors.join(' ') }
              : { key: 'errInstalledPackValidation' }
          );
        }
      }
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed installing layout '${entry.id}':`, err);
      setActionError(
        err instanceof Error
          ? { raw: err.message }
          : { key: 'errDownloadPack', params: { name: entry.name } }
      );
    } finally {
      setBusyPackId(null);
    }
  };

  const handleUninstallLayout = async (id: string) => {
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
      if (scopeBindings.globalId === id) setScopedLayoutBinding('global', DEFAULT_KITE_TEMPLATE.id);
      if (scopeBindings.byMode?.code === id) clearScopedLayoutBinding('mode', 'code');
      if (scopeBindings.byMode?.chat === id) clearScopedLayoutBinding('mode', 'chat');
      for (const [wsId, boundId] of Object.entries(scopeBindings.byWorkspace ?? {})) {
        if (boundId === id) clearScopedLayoutBinding('workspace', wsId);
      }
      if (res.revertedToDefault || activeTemplateId === id) await resetToDefault();
      else if (isPreviewing && previewTemplateManifest?.id === id) handleRevertPreview();
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed uninstalling layout '${id}':`, err);
      setActionError(err instanceof Error ? { raw: err.message } : { key: 'errUninstallLayout' });
    } finally {
      setBusyPackId(null);
    }
  };

  const handleCleanupLegacyLayouts = async (ids: string[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      await handleUninstallLayout(id);
    }
  };

  const handleInstallMod = async (entry: ModCatalogEntryDto, enableAfter: boolean) => {
    setBusyPackId(entry.id);
    setActionError(null);
    try {
      const dto = await installModPack(entry.id);
      const manifest = await loadInstalledModForRuntime(dto.id);
      if (!manifest) {
        setActionError({ key: 'errModManifestValidation', params: { name: dto.name } });
        return;
      }
      const regRes = registerInstalledMod(manifest, {
        installedAtMs: dto.installedAtMs,
        sha256: dto.sha256,
      });
      if (!regRes.ok) {
        setActionError({ raw: regRes.errors.join(' ') });
        return;
      }
      setInstalledModsDto((prev) => [...prev.filter((item) => item.id !== dto.id), dto]);
      setModCatalog((prev) =>
        prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, dto.id, true, dto.version) } : prev
      );
      if (enableAfter) enableRegionMod(dto.id);
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed installing mod '${entry.id}':`, err);
      setActionError(
        err instanceof Error
          ? { raw: err.message }
          : { key: 'errInstallMod', params: { name: entry.name } }
      );
    } finally {
      setBusyPackId(null);
    }
  };

  const handleUninstallMod = async (id: string) => {
    setBusyPackId(id);
    setActionError(null);
    try {
      await uninstallModPack(id);
      disableRegionMod(id);
      unregisterInstalledMod(id);
      setInstalledModsDto((prev) => prev.filter((item) => item.id !== id));
      setModCatalog((prev) =>
        prev ? { ...prev, entries: patchCatalogInstallState(prev.entries, id, false, null) } : prev
      );
    } catch (err) {
      console.warn(`[TemplateMarketplaceSection] Failed uninstalling mod '${id}':`, err);
      setActionError(err instanceof Error ? { raw: err.message } : { key: 'errUninstallMod' });
    } finally {
      setBusyPackId(null);
    }
  };

  const handleSelectModRegion = (id: string, region: ModRegion) => setModRegion(id, region);
  const activeRefreshLoading = pillar === 'layouts' ? layoutCatalogLoading : modCatalogLoading;
  const handleRefreshCatalog = () => {
    if (pillar === 'layouts') void loadLayoutCatalog();
    else void loadModCatalog();
  };

  const installedLayoutIds = useMemo(
    () => [DEFAULT_KITE_TEMPLATE.id, ...installedLayouts.map((item) => item.id)],
    [installedLayouts]
  );
  const catalogLayoutIds = useMemo(
    () => (layoutCatalog?.entries ?? []).map((item) => item.id),
    [layoutCatalog]
  );

  const quickPreviewItems = useMemo<GalleryQuickPreviewItem[]>(
    () =>
      buildGalleryQuickPreviewItems({
        quickPreview,
        installedLayouts,
        manifestById,
        isLayoutActiveForScope,
        layoutCatalogById,
        layoutCatalog,
        availableMods,
        installedModSizeById,
        isModEnabled,
        modCatalogById,
      }),
    [
      quickPreview,
      installedLayouts,
      manifestById,
      isLayoutActiveForScope,
      layoutCatalogById,
      layoutCatalog,
      availableMods,
      installedModSizeById,
      isModEnabled,
      modCatalogById,
    ]
  );

  const quickPreviewActiveIndex = useMemo(() => {
    if (!quickPreview || quickPreviewItems.length === 0) return 0;
    const found = quickPreviewItems.findIndex((item) => item.id === quickPreview.activeId);
    return found >= 0 ? found : 0;
  }, [quickPreview, quickPreviewItems]);

  return (
    <section aria-labelledby="visual-templates-heading" className="settings-group tpl-marketplace">
      <div className="tpl-marketplace__header-row">
        <div className="tpl-marketplace__header-copy">
          <h2 className="settings-group__title" id="visual-templates-heading">
            {t('galleryTitle')}
          </h2>
          <p className="tpl-marketplace__subtitle">{t('gallerySubtitle')}</p>
        </div>

        <div className="tpl-marketplace__toolbar-right">
          <button
            className="secondary-button tpl-marketplace__refresh-btn"
            data-testid="settings-open-full-marketplace"
            onClick={() => openMarketplace({ pillar, subTab })}
            type="button"
          >
            <SparklesIcon aria-hidden="true" size={13} />
            <span>{t('openFullGallery')}</span>
          </button>

          <fieldset aria-label={t('galleryCategoryAria')} className="ui-segmented">
            <button
              aria-pressed={pillar === 'layouts'}
              className="ui-segmented__item"
              data-testid="gallery-pillar-layouts"
              onClick={() => handleSelectPillar('layouts')}
              type="button"
            >
              {pillar === 'layouts' && <SegmentedIndicator group="settings-gallery-pillar" />}
              <span>{t('pillarLayouts')}</span>
            </button>
            <button
              aria-pressed={pillar === 'mods'}
              className="ui-segmented__item"
              data-testid="gallery-pillar-mods"
              onClick={() => handleSelectPillar('mods')}
              type="button"
            >
              {pillar === 'mods' && <SegmentedIndicator group="settings-gallery-pillar" />}
              <span>{t('pillarMods')}</span>
            </button>
          </fieldset>
        </div>
      </div>

      <div className="tpl-marketplace__controls-row">
        <fieldset aria-label={t('galleryViewAria')} className="ui-segmented">
          <button
            aria-pressed={subTab === 'installed'}
            className="ui-segmented__item"
            onClick={() => handleSelectSubTab('installed')}
            type="button"
          >
            {subTab === 'installed' && <SegmentedIndicator group="settings-gallery-subtab" />}
            <span>{t('subTabInstalled')}</span>
          </button>
          <button
            aria-pressed={subTab === 'gallery'}
            className="ui-segmented__item"
            onClick={() => handleSelectSubTab('gallery')}
            type="button"
          >
            {subTab === 'gallery' && <SegmentedIndicator group="settings-gallery-subtab" />}
            <span>{t('subTabGallery')}</span>
          </button>
        </fieldset>

        <div className="tpl-marketplace__toolbar-right">
          {pillar === 'layouts' && activeTemplateId !== DEFAULT_KITE_TEMPLATE.id && !isPreviewing && (
            <button
              className="secondary-button tpl-marketplace__refresh-btn"
              disabled={busyPackId !== null}
              onClick={() => {
                setScopedLayoutBinding('global', DEFAULT_KITE_TEMPLATE.id);
                void resetToDefault();
              }}
              type="button"
            >
              <span>{t('resetToDefault')}</span>
            </button>
          )}
          {subTab === 'gallery' && (
            <button
              className="secondary-button tpl-marketplace__refresh-btn"
              disabled={activeRefreshLoading}
              onClick={handleRefreshCatalog}
              type="button"
            >
              <RefreshCwIcon aria-hidden="true" size={13} />
              <span>{activeRefreshLoading ? t('refreshingCatalog') : t('refreshCatalog')}</span>
            </button>
          )}
        </div>
      </div>

      {pillar === 'layouts' && (
        <LayoutScopeBar
          activeTemplateId={activeTemplateId}
          onSelectScope={setSelectedScope}
          resolveLayoutName={resolveLayoutName}
          scopeBindings={scopeBindings}
          selectedScope={selectedScope}
          workspaceContext={workspaceContext}
        />
      )}

      <div className="tpl-marketplace__info-strip" data-testid="template-memory-strip">
        <span className="tpl-marketplace__info-text">
          <SparklesIcon aria-hidden="true" size={12} />
          <span>{pillar === 'layouts' ? t('layoutsMemoryInfo') : t('modsMemoryInfo')}</span>
        </span>
        <span className="tpl-marketplace__footprint-pill">
          {pillar === 'layouts'
            ? installedLayouts.length === 0
              ? t('zeroExtraDisk')
              : t('layoutsOnDisk', {
                  count: installedLayouts.length,
                  size: formatBytes(totalInstalledLayoutBytes),
                })
            : subTab === 'gallery'
              ? t('modsCatalogFootprint', {
                  catalog: modCatalog?.entries.length ?? 0,
                  installed: availableMods.length,
                  enabled: enabledMods.length,
                })
              : t('modsInstalledFootprint', {
                  installed: availableMods.length,
                  enabled: enabledMods.length,
                  size: formatBytes(totalInstalledModBytes),
                })}
        </span>
      </div>

      {isPreviewing && previewTemplateManifest && (
        <div
          aria-label={t('previewBannerAria')}
          className="tpl-marketplace__banner tpl-marketplace__banner--preview"
          data-testid="template-preview-banner"
          role="region"
        >
          <div className="tpl-marketplace__banner-copy">
            <span className="tpl-marketplace__banner-title">
              {t('previewBannerTitle', { name: previewTemplateManifest.name })}
            </span>
            <span>{t('previewBannerSubtitle')}</span>
          </div>
          <div className="tpl-marketplace__banner-actions">
            <button
              className="primary-button tpl-marketplace__banner-btn"
              onClick={() => void handleCommitPreview(previewTemplateManifest)}
              type="button"
            >
              <CheckIcon aria-hidden="true" size={12} />
              <span>{t('confirmAndKeep')}</span>
            </button>
            <button
              className="secondary-button tpl-marketplace__banner-btn"
              onClick={handleRevertPreview}
              type="button"
            >
              <span>
                {activeTemplateId === DEFAULT_KITE_TEMPLATE.id
                  ? t('revertToDefault')
                  : t('revertToPrevious')}
              </span>
            </button>
            {activeTemplateId !== DEFAULT_KITE_TEMPLATE.id && (
              <button
                className="ghost-button tpl-marketplace__banner-btn"
                onClick={() => {
                  dispatchSettingsPreviewHud({ active: false });
                  setScopedLayoutBinding('global', DEFAULT_KITE_TEMPLATE.id);
                  void resetToDefault();
                }}
                type="button"
              >
                <span>{t('resetToDefault')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {fallbackNotice && (
        <div
          className="tpl-marketplace__banner tpl-marketplace__banner--notice"
          data-testid="template-fallback-notice"
        >
          <div className="tpl-marketplace__banner-copy">
            <AlertCircleIcon aria-hidden="true" size={14} />
            <span>{fallbackNotice}</span>
          </div>
          <button
            aria-label={t('dismissNoticeAria')}
            className="ghost-button tpl-marketplace__banner-btn"
            onClick={clearFallbackNotice}
            type="button"
          >
            <XIcon aria-hidden="true" size={12} />
            <span>{t('closeAction')}</span>
          </button>
        </div>
      )}

      {actionError && (
        <div
          className="tpl-marketplace__banner tpl-marketplace__banner--error"
          data-testid="template-action-error"
          role="alert"
        >
          <div className="tpl-marketplace__banner-copy">
            <AlertCircleIcon aria-hidden="true" size={14} />
            <span className="tpl-marketplace__banner-title">
              {'key' in actionError ? t(actionError.key, actionError.params) : actionError.raw}
            </span>
          </div>
          <button
            aria-label={t('closeErrorAria')}
            className="ghost-button tpl-marketplace__banner-btn"
            onClick={() => setActionError(null)}
            type="button"
          >
            <XIcon aria-hidden="true" size={12} />
          </button>
        </div>
      )}

      {pillar === 'layouts' ? (
        <LayoutsPillarView
          busyPackId={busyPackId}
          catalogLayoutIds={catalogLayoutIds}
          failedImages={failedImages}
          getOptInsForLayout={getOptInsForLayout}
          installedLayoutIds={installedLayoutIds}
          installedLayouts={installedLayouts}
          installedLayoutsLoading={installedLayoutsLoading}
          isLayoutActiveForScope={isLayoutActiveForScope}
          layoutCatalog={layoutCatalog}
          layoutCatalogById={layoutCatalogById}
          layoutCatalogLoading={layoutCatalogLoading}
          manifestById={manifestById}
          onApplyLayout={(id, optIns) => void handleApplyLayout(id, optIns)}
          onChangeOptInsForLayout={(id, next) => setOptInsForLayout(id, next)}
          onCleanupLegacyLayouts={(ids) => void handleCleanupLegacyLayouts(ids)}
          onInstallLayout={(item, previewAfter) => void handleInstallLayout(item, previewAfter)}
          onMarkImageFailed={markImageFailed}
          onPreviewLayout={(id, name) => void handlePreviewInstalledLayout(id, name)}
          onQuickPreview={(source, orderedIds, activeId) =>
            setQuickPreview({ source, orderedIds, activeId })
          }
          onUninstallLayout={(id) => void handleUninstallLayout(id)}
          selectedScope={selectedScope}
          subTab={subTab}
        />
      ) : (
        <ModsPillarView
          availableMods={availableMods}
          busyPackId={busyPackId}
          getModRegion={getModRegion}
          installedModSizeById={installedModSizeById}
          installedModsLoading={installedModsLoading}
          isModEnabled={isModEnabled}
          modCatalog={modCatalog}
          modCatalogById={modCatalogById}
          modCatalogLoading={modCatalogLoading}
          onInstallMod={(item, enableAfter) => void handleInstallMod(item, enableAfter)}
          onQuickPreviewMod={(activeId, orderedIds) =>
            setQuickPreview({
              source: subTab === 'installed' ? 'mods-installed' : 'mods-catalog',
              orderedIds,
              activeId,
            })
          }
          onSelectRegion={handleSelectModRegion}
          onSideloaded={handleModSideloaded}
          onToggleMod={(id) => toggleRegionMod(id)}
          onUninstallMod={(id) => void handleUninstallMod(id)}
          subTab={subTab}
          workspaceId={workspaceContext.currentWorkspaceId}
        />
      )}

      <GalleryQuickPreviewModal
        activeIndex={quickPreviewActiveIndex}
        activeTemplate={activeTemplate}
        busyPackId={busyPackId}
        getLayoutOptIns={getOptInsForLayout}
        isOpen={Boolean(quickPreview && quickPreviewItems.length > 0)}
        items={quickPreviewItems}
        manifestById={manifestById}
        onApplyLayout={(id, optIns) => void handleApplyLayout(id, optIns ?? getOptInsForLayout(id))}
        onChangeLayoutOptIns={setOptInsForLayout}
        onClose={() => setQuickPreview(null)}
        onInstallLayout={(entry, previewAfter) => void handleInstallLayout(entry, previewAfter)}
        onInstallMod={(entry, enableAfter) => void handleInstallMod(entry, enableAfter)}
        onPreviewLayoutLive={(id, name) => void handlePreviewInstalledLayout(id, name)}
        onSelectIndex={(nextIndex) => {
          const nextItem = quickPreviewItems[nextIndex];
          if (!nextItem) return;
          setQuickPreview((prev) => (prev ? { ...prev, activeId: nextItem.id } : prev));
        }}
        onSelectScope={setSelectedScope}
        onToggleMod={(id) => toggleRegionMod(id)}
        onUninstallLayout={(id) => void handleUninstallLayout(id)}
        onUninstallMod={(id) => void handleUninstallMod(id)}
        selectedScope={selectedScope}
        workspaceContext={workspaceContext}
      />
    </section>
  );
};
