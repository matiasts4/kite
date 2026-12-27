import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_KITE_TEMPLATE } from '../../../lib/templates/templateSchema';
import {
  consumeMarketplaceHint,
  OPEN_MARKETPLACE_EVENT,
  type OpenMarketplaceDetail,
} from '../../../lib/marketplaceNav';
import { getLocalizedModMeta } from '../../../lib/mods/modLocalization';
import type { ModCategory } from '../../../lib/mods/modTypes';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { applyBackdropPresetGlobally } from '../../../lib/theme/wallpaperRegistry';
import { readThemeCustomizations, type BackdropPresetId } from '../../../lib/themeCustomizations';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import {
  CURATED_STUDIO3D_MARKETPLACE_PACKS,
  installStudio3DPack,
  uninstallStudio3DPack,
  useInstalledStudio3DPacks,
} from '../../../lib/pack/studio3dCharacterPacks';
import type { SelectMenuRow } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { GalleryQuickPreviewModal } from '../settings/GalleryQuickPreviewModal';
import { matchesModFilters, type ModCategoryFilter, type ModRegionFilter } from '../settings/ModGalleryToolbar';
import { useGalleryMarketplaceState } from './useGalleryMarketplaceState';
import { InstalledPluginDrawer } from '../plugins/InstalledPluginDrawer';
import { InstallPluginModal } from '../plugins/InstallPluginModal';
import { AddCustomMcpModal } from '../plugins/AddCustomMcpModal';
import { useInstalledPlugins } from '../plugins/useInstalledPlugins';
import { useAgentPluginCoverage } from '../plugins/useAgentPluginCoverage';
import {
  BUILT_IN_CHARACTER_CARDS,
  SORT_ROW_KEYS,
  matchesLayoutTagFilter,
  type CharacterCategoryFilter,
  type LayoutTagFilter,
  type SortOrder,
  type WallpaperCategoryFilter,
} from './marketplaceFilters';
import { MarketplaceHeaderBar } from './MarketplaceHeaderBar';
import { MarketplacePluginsPillar } from './MarketplacePluginsPillar';
import { MarketplaceTemplatesPillar } from './MarketplaceTemplatesPillar';
import { MarketplaceMediaPillars } from './MarketplaceMediaPillars';
import './marketplace-view.css';

export interface MarketplaceViewProps {
  onClose: () => void;
}

export const MarketplaceView: React.FC<MarketplaceViewProps> = ({ onClose }) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const state = useGalleryMarketplaceState({
    initialPillar: 'plugins',
    initialSubTab: 'gallery',
    eagerCatalogs: true,
    onStartLivePreview: onClose,
  });

  const installedPluginsRuntime = useInstalledPlugins({
    workspaceId: state.workspaceContext.currentWorkspaceId,
  });
  const pluginCoverage = useAgentPluginCoverage();
  const [pluginCatalogSummary, setPluginCatalogSummary] = useState<{ total: number; installed: number }>({
    total: 0,
    installed: 0,
  });
  const [pluginRefreshToken, setPluginRefreshToken] = useState(0);
  const [activePluginDirId, setActivePluginDirId] = useState<string | null>(null);
  const [installLocalPluginOpen, setInstallLocalPluginOpen] = useState(false);
  const [addCustomMcpOpen, setAddCustomMcpOpen] = useState(false);

  const [query, setQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('featured');
  const [layoutFilter, setLayoutFilter] = useState<LayoutTagFilter>('all');
  const [modCategoryFilter, setModCategoryFilter] = useState<ModCategoryFilter>('all');
  const [modRegionFilter, setModRegionFilter] = useState<ModRegionFilter>('all');
  const [charCategoryFilter, setCharCategoryFilter] = useState<CharacterCategoryFilter>('all');
  const [sideloadCharPath, setSideloadCharPath] = useState('');
  const [wallCategoryFilter, setWallCategoryFilter] = useState<WallpaperCategoryFilter>('all');
  const [sideloadWallPath, setSideloadWallPath] = useState('');
  const [activeBackdropPreset, setActiveBackdropPreset] = useState<BackdropPresetId>(
    () => readThemeCustomizations().backdrop.preset,
  );
  const [activePixelPreset, setActivePixelPreset] = usePackPixelPreset();
  const installedStudio3DPacks = useInstalledStudio3DPacks();
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncBackdrop = () => setActiveBackdropPreset(readThemeCustomizations().backdrop.preset);
    window.addEventListener('kite:theme-changed', syncBackdrop);
    window.addEventListener('storage', syncBackdrop);
    return () => {
      window.removeEventListener('kite:theme-changed', syncBackdrop);
      window.removeEventListener('storage', syncBackdrop);
    };
  }, []);

  const applyHint = (hint: OpenMarketplaceDetail | null) => {
    if (!hint) return;
    if (hint.pillar) state.setPillar(hint.pillar);
    if (hint.subTab) {
      const targetPillar = hint.pillar ?? state.pillar;
      state.setSubTabDirect((prev) => ({ ...prev, [targetPillar]: hint.subTab! }));
    }
    if (typeof hint.query === 'string') setQuery(hint.query);
  };

  useEffect(() => {
    applyHint(consumeMarketplaceHint());
    if (typeof window === 'undefined') return undefined;
    const onOpen = (event: Event) => {
      applyHint((event as CustomEvent<OpenMarketplaceDetail | undefined>).detail ?? null);
    };
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MARKETPLACE_EVENT, onOpen);
    // Subscribe once for external marketplace navigation hints
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (state.quickPreview) return;
      const target = event.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (event.key === '/' && !isEditable && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.key === 'Escape' && document.activeElement === searchInputRef.current && query) {
        event.preventDefault();
        setQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.quickPreview, query]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredCatalogLayouts = useMemo(() => {
    const raw = state.layoutCatalog?.entries ?? [];
    const filtered = raw.filter((entry) => {
      if (!matchesLayoutTagFilter(entry.tags, entry.id, layoutFilter)) return false;
      if (!normalizedQuery) return true;
      const hay = `${entry.name} ${entry.id} ${entry.description} ${entry.tags.join(' ')}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
    if (sortOrder === 'name') return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    if (sortOrder === 'size') {
      return [...filtered].sort((a, b) => (a.downloadSizeBytes || 0) - (b.downloadSizeBytes || 0));
    }
    return filtered;
  }, [state.layoutCatalog, layoutFilter, normalizedQuery, sortOrder]);

  const galleryLayoutCards = useMemo(() => {
    const includeDefault =
      layoutFilter === 'all' &&
      (!normalizedQuery ||
        'default estandar base kite'.includes(normalizedQuery) ||
        DEFAULT_KITE_TEMPLATE.description.toLowerCase().includes(normalizedQuery));
    return { includeDefault, entries: filteredCatalogLayouts };
  }, [filteredCatalogLayouts, layoutFilter, normalizedQuery]);

  const installedLayoutIds = useMemo(
    () => [DEFAULT_KITE_TEMPLATE.id, ...state.installedLayouts.map((item) => item.id)],
    [state.installedLayouts],
  );

  const galleryLayoutPreviewIds = useMemo(
    () => [
      ...(galleryLayoutCards.includeDefault ? [DEFAULT_KITE_TEMPLATE.id] : []),
      ...galleryLayoutCards.entries.map((entry) => entry.id),
    ],
    [galleryLayoutCards],
  );

  const officialBuiltInMods = useMemo(
    () => state.availableMods.filter((entry) => entry.origin === 'built-in'),
    [state.availableMods],
  );

  const filteredGalleryMods = useMemo(() => {
    const builtins = officialBuiltInMods
      .filter((entry) =>
        matchesModFilters(
          {
            id: entry.manifest.id,
            name: entry.manifest.name,
            description: entry.manifest.description,
            tags: entry.manifest.tags,
            category: entry.manifest.category,
            allowedRegions: entry.manifest.allowedRegions,
            allowedSlots: entry.manifest.allowedSlots,
          },
          query,
          modRegionFilter,
          modCategoryFilter,
        ),
      )
      .map((entry) => {
        const localized = getLocalizedModMeta(
          entry.manifest.id,
          entry.manifest.name,
          entry.manifest.description,
          locale,
        );
        return {
          kind: 'builtin' as const,
          id: entry.manifest.id,
          name: localized.name,
          author: entry.manifest.author || 'Kite Code',
          category: entry.manifest.category as ModCategory,
          runtimeKind: entry.manifest.runtimeKind,
          iconName: entry.manifest.iconName,
          allowedRegions: entry.manifest.allowedRegions,
          allowedSlots: entry.manifest.allowedSlots,
          defaultSlots: entry.manifest.defaultSlots,
          defaultRegion: entry.manifest.defaultRegion,
          isEnabled: state.isModEnabled(entry.manifest.id),
          sizeBytes: 0,
          previewImageUrl: entry.manifest.previewImageUrl,
          previewImages: entry.manifest.previewImages,
          previewImageSha256: entry.manifest.previewImageSha256,
        };
      });

    const catalogItems = (state.modCatalog?.entries ?? [])
      .filter((entry) => {
        const localized = getLocalizedModMeta(entry.id, entry.name, entry.description, locale);
        return matchesModFilters(
          {
            id: entry.id,
            name: `${localized.name} ${entry.name}`,
            description: `${localized.description} ${entry.description}`,
            tags: entry.tags,
            category: entry.category,
            allowedRegions: entry.allowedRegions,
            allowedSlots: entry.allowedSlots,
          },
          query,
          modRegionFilter,
          modCategoryFilter,
        );
      })
      .map((entry) => {
        const localized = getLocalizedModMeta(entry.id, entry.name, entry.description, locale);
        return {
          kind: 'catalog' as const,
          id: entry.id,
          name: localized.name,
          author: entry.author || 'Kite Code',
          category: entry.category,
          runtimeKind: entry.runtimeKind,
          iconName: entry.iconName,
          allowedRegions: entry.allowedRegions,
          allowedSlots: entry.allowedSlots,
          defaultSlots: entry.defaultSlots,
          defaultRegion: entry.defaultRegion,
          isInstalled: entry.installed,
          isEnabled: state.isModEnabled(entry.id),
          hasUpdate: entry.updateAvailable,
          sizeBytes: entry.downloadSizeBytes || 0,
          previewImageUrl: entry.previewImageUrl,
          previewImages: entry.previewImages,
          previewImageSha256: entry.previewImageSha256,
        };
      });

    const merged = [...builtins, ...catalogItems];
    if (sortOrder === 'name') return merged.sort((a, b) => a.name.localeCompare(b.name));
    if (sortOrder === 'size') return merged.sort((a, b) => a.sizeBytes - b.sizeBytes);
    return merged;
  }, [officialBuiltInMods, state.modCatalog, state.isModEnabled, query, modRegionFilter, modCategoryFilter, sortOrder, locale]);

  const galleryModPreviewIds = useMemo(
    () => filteredGalleryMods.map((item) => item.id),
    [filteredGalleryMods],
  );

  const installedCharacterIdSet = useMemo(
    () => new Set(state.installedCharacterRuntimes.map((r) => r.dto.id)),
    [state.installedCharacterRuntimes],
  );

  const installedStudio3DIdSet = useMemo(
    () => new Set(installedStudio3DPacks.map((p) => p.id)),
    [installedStudio3DPacks],
  );

  const filteredGalleryCharacters = useMemo(() => {
    const builtins = BUILT_IN_CHARACTER_CARDS.filter((card) => {
      if (charCategoryFilter === 'studio3d') {
        if (card.engine !== 'studio3d') return false;
      } else if (charCategoryFilter !== 'all' && card.category !== charCategoryFilter) {
        return false;
      }
      if (!normalizedQuery) return true;
      const archText = Object.values(card.archetypes)
        .map((a) => `${a.label} ${a.subtitle}`)
        .join(' ');
      const hay = `${card.name} ${card.id} ${card.description} ${card.engine} ${archText} canine wolf pack clover studio 3d`.toLowerCase();
      return hay.includes(normalizedQuery);
    }).map((card) => ({
      kind: 'builtin' as const,
      ...card,
      installed: true,
      updateAvailable: false,
      sizeBytes: 0,
      previewImageUrl: null as string | null,
      previewImageSha256: null as string | null,
      catalogEntry: null,
    }));

    const studio3dCurated = CURATED_STUDIO3D_MARKETPLACE_PACKS.filter((pack) => {
      if (charCategoryFilter !== 'all' && charCategoryFilter !== 'studio3d' && pack.category !== charCategoryFilter) {
        return false;
      }
      if (!normalizedQuery) return true;
      const archText = Object.values(pack.archetypes)
        .map((a) => `${a.label} ${a.subtitle}`)
        .join(' ');
      const hay = `${pack.name} ${pack.id} ${pack.description} ${pack.tags.join(' ')} ${archText}`.toLowerCase();
      return hay.includes(normalizedQuery);
    }).map((pack) => ({
      kind: 'studio3d-curated' as const,
      engine: 'studio3d' as const,
      id: pack.id,
      name: pack.name,
      author: pack.author,
      description: pack.description,
      category: pack.category,
      frameWidth: 64,
      frameHeight: 64,
      archetypes: pack.archetypes,
      installed: installedStudio3DIdSet.has(pack.id),
      updateAvailable: false,
      sizeBytes: pack.sizeBytes,
      previewImageUrl: null as string | null,
      previewImageSha256: null as string | null,
      catalogEntry: null,
    }));

    const catalogItems = (state.characterCatalog?.entries ?? [])
      .filter((entry) => {
        if (charCategoryFilter === 'studio3d') return false;
        if (charCategoryFilter !== 'all' && entry.category !== charCategoryFilter) return false;
        if (!normalizedQuery) return true;
        const archText = Object.values(entry.archetypes)
          .map((a) => `${a.label} ${a.subtitle}`)
          .join(' ');
        const hay = `${entry.name} ${entry.id} ${entry.description} ${entry.tags.join(' ')} ${archText}`.toLowerCase();
        return hay.includes(normalizedQuery);
      })
      .map((entry) => ({
        kind: 'catalog' as const,
        engine: 'pixel' as const,
        id: entry.id,
        name: entry.name,
        author: entry.author || 'Kite Studio',
        description: entry.description,
        category: entry.category,
        frameWidth: entry.frameWidth,
        frameHeight: entry.frameHeight,
        archetypes: entry.archetypes,
        installed: entry.installed || installedCharacterIdSet.has(entry.id),
        updateAvailable: entry.updateAvailable,
        sizeBytes: entry.downloadSizeBytes || 0,
        previewImageUrl: entry.previewImageUrl ?? null,
        previewImageSha256: entry.previewImageSha256 ?? null,
        catalogEntry: entry,
      }));

    // Order: Studio 3D built-in + Studio 3D curated collections first, followed by built-in & catalog Pixel packs
    const studioBuiltins = builtins.filter((c) => c.engine === 'studio3d');
    const pixelBuiltins = builtins.filter((c) => c.engine !== 'studio3d');
    const merged = [...studioBuiltins, ...studio3dCurated, ...pixelBuiltins, ...catalogItems];
    if (sortOrder === 'name') return merged.sort((a, b) => a.name.localeCompare(b.name));
    if (sortOrder === 'size') return merged.sort((a, b) => a.sizeBytes - b.sizeBytes);
    return merged;
  }, [
    state.characterCatalog,
    installedCharacterIdSet,
    installedStudio3DIdSet,
    charCategoryFilter,
    normalizedQuery,
    sortOrder,
  ]);

  const installedWallpaperIdSet = useMemo(
    () => new Set(state.installedWallpaperRuntimes.map((r) => r.dto.id)),
    [state.installedWallpaperRuntimes],
  );

  const filteredGalleryWallpapers = useMemo(() => {
    const items = (state.wallpaperCatalog?.entries ?? [])
      .filter((entry) => {
        if (wallCategoryFilter !== 'all' && entry.category !== wallCategoryFilter) return false;
        if (!normalizedQuery) return true;
        const hay =
          `${entry.name} ${entry.id} ${entry.description} ${entry.tags.join(' ')} ${entry.category} ${entry.tone}`.toLowerCase();
        return hay.includes(normalizedQuery);
      })
      .map((entry) => ({
        entry,
        installed: entry.installed || installedWallpaperIdSet.has(entry.id),
      }));
    if (sortOrder === 'name') return items.sort((a, b) => a.entry.name.localeCompare(b.entry.name));
    if (sortOrder === 'size') {
      return items.sort((a, b) => (a.entry.downloadSizeBytes || 0) - (b.entry.downloadSizeBytes || 0));
    }
    return items;
  }, [state.wallpaperCatalog, installedWallpaperIdSet, wallCategoryFilter, normalizedQuery, sortOrder]);

  const counts = {
    pluginCount: pluginCatalogSummary.total,
    installedPluginCount: installedPluginsRuntime.plugins.length,
    layoutCount: (state.layoutCatalog?.entries.length ?? 0) + 1,
    installedLayoutCount: state.installedLayouts.length + 1,
    modCount: officialBuiltInMods.length + (state.modCatalog?.entries.length ?? 0),
    installedModCount: state.availableMods.length,
    characterCount:
      BUILT_IN_CHARACTER_CARDS.length +
      CURATED_STUDIO3D_MARKETPLACE_PACKS.length +
      (state.characterCatalog?.entries.length ?? 0),
    installedCharacterCount:
      BUILT_IN_CHARACTER_CARDS.length +
      installedStudio3DPacks.length +
      state.installedCharacterRuntimes.length,
    wallpaperCount: state.wallpaperCatalog?.entries.length ?? 0,
    installedWallpaperCount: state.installedWallpaperRuntimes.length,
  };

  const activeInstalledPlugin = useMemo(
    () => installedPluginsRuntime.plugins.find((p) => p.dirId === activePluginDirId) ?? null,
    [installedPluginsRuntime.plugins, activePluginDirId],
  );

  const footprintBytes =
    state.pillar === 'plugins'
      ? 0
      : state.pillar === 'layouts'
        ? state.totalInstalledLayoutBytes
        : state.pillar === 'characters'
          ? state.totalInstalledCharacterBytes
          : state.pillar === 'wallpapers'
            ? state.totalInstalledWallpaperBytes
            : state.totalInstalledModBytes;

  const quickPreviewActiveIndex = useMemo(() => {
    if (!state.quickPreview || state.quickPreviewItems.length === 0) return 0;
    const idx = state.quickPreviewItems.findIndex((item) => item.id === state.quickPreview?.activeId);
    return idx >= 0 ? idx : 0;
  }, [state.quickPreview, state.quickPreviewItems]);

  const sortRows: SelectMenuRow[] = useMemo(
    () =>
      SORT_ROW_KEYS.map((row) => ({
        id: row.id,
        title: t(row.titleKey),
        detail: t(row.detailKey),
      })),
    [t],
  );

  const isLoading =
    state.pillar === 'plugins'
      ? installedPluginsRuntime.loading
      : state.pillar === 'layouts'
        ? state.layoutCatalogLoading || state.installedLayoutsLoading
        : state.pillar === 'characters'
          ? state.characterCatalogLoading || state.installedCharactersLoading
          : state.pillar === 'wallpapers'
            ? state.wallpaperCatalogLoading || state.installedWallpapersLoading
            : state.modCatalogLoading || state.installedModsLoading;

  const handleRefreshMarketplace = () => {
    if (state.pillar === 'plugins') {
      setPluginRefreshToken((prev) => prev + 1);
      void installedPluginsRuntime.refresh(true);
      return;
    }
    state.handleRefreshAll();
  };

  const handleSideloadLocalCharacterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = sideloadCharPath.trim();
    if (!trimmed || !isTauriEnvironment()) return;
    await state.handleSideloadCharacterPack(trimmed);
    setSideloadCharPath('');
  };

  const handleSideloadLocalWallpaperSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = sideloadWallPath.trim();
    if (!trimmed || !isTauriEnvironment()) return;
    await state.handleSideloadWallpaper(trimmed);
    setSideloadWallPath('');
  };

  return (
    <section
      aria-label={t('mktGalleryAria')}
      className="mkt-view"
      data-testid="marketplace-view"
    >
      <div className="mkt-view__scroll">
        <div className="mkt-view__container">
          <MarketplaceHeaderBar
            actionError={state.actionError}
            charCategoryFilter={charCategoryFilter}
            counts={counts}
            fallbackNotice={state.fallbackNotice}
            footprintBytes={footprintBytes}
            isLoading={isLoading}
            layoutFilter={layoutFilter}
            modCategoryFilter={modCategoryFilter}
            modRegionFilter={modRegionFilter}
            onCharCategoryFilterChange={setCharCategoryFilter}
            onClose={onClose}
            onDismissError={() => state.setActionError(null)}
            onDismissNotice={state.clearFallbackNotice}
            onLayoutFilterChange={setLayoutFilter}
            onModCategoryFilterChange={setModCategoryFilter}
            onModRegionFilterChange={setModRegionFilter}
            onQueryChange={setQuery}
            onRefresh={handleRefreshMarketplace}
            onSelectPillar={(next) => {
              state.setPillar(next);
              setQuery('');
            }}
            onSelectSubTab={state.setSubTab}
            onSortOrderChange={setSortOrder}
            onWallCategoryFilterChange={setWallCategoryFilter}
            pillar={state.pillar}
            query={query}
            searchInputRef={searchInputRef}
            sortOrder={sortOrder}
            sortRows={sortRows}
            subTab={state.subTab}
            wallCategoryFilter={wallCategoryFilter}
          />

          {state.pillar === 'plugins' && (
            <MarketplacePluginsPillar
              installedPlugins={installedPluginsRuntime.plugins}
              onExplorePlugins={() => state.setSubTab('gallery')}
              onOpenAddCustomMcp={() => setAddCustomMcpOpen(true)}
              onOpenInstallLocal={() => setInstallLocalPluginOpen(true)}
              onOpenPluginDetails={setActivePluginDirId}
              onRefreshPlugins={() => void installedPluginsRuntime.refresh(true)}
              onSummaryChange={setPluginCatalogSummary}
              onTogglePluginEnabled={installedPluginsRuntime.toggleEnabled}
              onUpdatePluginRuntimeSettings={installedPluginsRuntime.updateSettings}
              pluginRefreshToken={pluginRefreshToken}
              pluginRuntimeError={installedPluginsRuntime.error}
              pluginRuntimeSettings={installedPluginsRuntime.settings}
              query={query}
              subTab={state.subTab}
              workspaceId={state.workspaceContext.currentWorkspaceId}
            />
          )}

          {(state.pillar === 'layouts' || state.pillar === 'mods') && (
            <MarketplaceTemplatesPillar
              activeTemplateId={state.activeTemplateId}
              availableMods={state.availableMods}
              busyPackId={state.busyPackId}
              failedImages={state.failedImages}
              filteredGalleryMods={filteredGalleryMods}
              galleryLayoutCards={galleryLayoutCards}
              galleryLayoutPreviewIds={galleryLayoutPreviewIds}
              galleryModPreviewIds={galleryModPreviewIds}
              getModRegion={state.getModRegion}
              getOptInsForLayout={state.getOptInsForLayout}
              installedLayoutIds={installedLayoutIds}
              installedLayouts={state.installedLayouts}
              installedModSizeById={state.installedModSizeById}
              installedModsLoading={state.installedModsLoading}
              isLayoutActiveForScope={state.isLayoutActiveForScope}
              isModEnabled={state.isModEnabled}
              layoutCatalogById={state.layoutCatalogById}
              manifestById={state.manifestById}
              modCatalog={state.modCatalog}
              modCatalogById={state.modCatalogById}
              modCatalogLoading={state.modCatalogLoading}
              officialBuiltInMods={officialBuiltInMods}
              onApplyLayout={(id, optIns) => void state.handleApplyLayout(id, optIns)}
              onCleanupLegacyLayouts={(ids) => void state.handleCleanupLegacyLayouts(ids)}
              onInstallLayout={(entry, previewAfter) => void state.handleInstallLayout(entry, previewAfter)}
              onInstallMod={(entry, enableAfter) => void state.handleInstallMod(entry, enableAfter)}
              onMarkImageFailed={state.markImageFailed}
              onModSideloaded={state.handleModSideloaded}
              onOpenQuickPreview={state.openQuickPreview}
              onPreviewInstalledLayout={(id, name) => void state.handlePreviewInstalledLayout(id, name)}
              onResetLayoutFilters={() => {
                setQuery('');
                setLayoutFilter('all');
              }}
              onResetModFilters={() => {
                setQuery('');
                setModCategoryFilter('all');
                setModRegionFilter('all');
              }}
              onSelectModRegion={state.setModRegion}
              onSelectScope={state.setSelectedScope}
              onToggleMod={state.toggleRegionMod}
              onUninstallLayout={(id) => void state.handleUninstallLayout(id)}
              onUninstallMod={(id) => void state.handleUninstallMod(id)}
              pillar={state.pillar}
              query={query}
              modCategoryFilter={modCategoryFilter}
              modRegionFilter={modRegionFilter}
              resolveLayoutName={state.resolveLayoutName}
              scopeBindings={state.scopeBindings}
              selectedScope={state.selectedScope}
              setOptInsForLayout={state.setOptInsForLayout}
              subTab={state.subTab}
              workspaceContext={state.workspaceContext}
            />
          )}

          {(state.pillar === 'characters' || state.pillar === 'wallpapers') && (
            <MarketplaceMediaPillars
              activeBackdropPreset={activeBackdropPreset}
              activePixelPreset={activePixelPreset}
              busyPackId={state.busyPackId}
              characterCatalogById={state.characterCatalogById}
              filteredGalleryCharacters={filteredGalleryCharacters}
              filteredGalleryWallpapers={filteredGalleryWallpapers}
              installedCharacterRuntimes={state.installedCharacterRuntimes}
              installedStudio3DPacks={installedStudio3DPacks}
              installedWallpaperRuntimes={state.installedWallpaperRuntimes}
              onApplyCharacter={setActivePixelPreset}
              onApplyWallpaper={applyBackdropPresetGlobally}
              onInstallCharacter={(entry, applyAfter) => void state.handleInstallCharacterPack(entry, applyAfter)}
              onInstallStudio3D={(id, applyAfter) => {
                if (installStudio3DPack(id) && applyAfter) {
                  setActivePixelPreset(id);
                }
              }}
              onInstallWallpaper={(entry, applyAfter) => void state.handleInstallWallpaper(entry, applyAfter)}
              onResetCharacterFilters={() => {
                setQuery('');
                setCharCategoryFilter('all');
              }}
              onResetWallpaperFilters={() => {
                setQuery('');
                setWallCategoryFilter('all');
              }}
              onSideloadCharPathChange={setSideloadCharPath}
              onSideloadCharSubmit={(e) => void handleSideloadLocalCharacterSubmit(e)}
              onSideloadWallPathChange={setSideloadWallPath}
              onSideloadWallSubmit={(e) => void handleSideloadLocalWallpaperSubmit(e)}
              onUninstallCharacter={(id) => void state.handleUninstallCharacterPack(id)}
              onUninstallStudio3D={(id) => {
                uninstallStudio3DPack(id);
              }}
              onUninstallWallpaper={(id) => void state.handleUninstallWallpaper(id)}
              pillar={state.pillar}
              sideloadCharPath={sideloadCharPath}
              sideloadWallPath={sideloadWallPath}
              subTab={state.subTab}
              wallpaperCatalogById={state.wallpaperCatalogById}
            />
          )}
        </div>
      </div>

      <GalleryQuickPreviewModal
        activeIndex={quickPreviewActiveIndex}
        activeTemplate={state.activeTemplate}
        busyPackId={state.busyPackId}
        getLayoutOptIns={state.getOptInsForLayout}
        isOpen={Boolean(state.quickPreview && state.quickPreviewItems.length > 0)}
        items={state.quickPreviewItems}
        manifestById={state.manifestById}
        onApplyLayout={(id, optIns) => void state.handleApplyLayout(id, optIns)}
        onChangeLayoutOptIns={state.setOptInsForLayout}
        onClose={() => state.setQuickPreview(null)}
        onInstallLayout={(entry, previewAfter) => void state.handleInstallLayout(entry, previewAfter)}
        onInstallMod={(entry, enableAfter) => void state.handleInstallMod(entry, enableAfter)}
        onPreviewLayoutLive={(id, name) => void state.handlePreviewInstalledLayout(id, name)}
        onSelectIndex={(nextIndex) => {
          const nextItem = state.quickPreviewItems[nextIndex];
          if (!nextItem) return;
          state.setQuickPreview((prev) => (prev ? { ...prev, activeId: nextItem.id } : prev));
        }}
        onSelectScope={state.setSelectedScope}
        onToggleMod={state.toggleRegionMod}
        onUninstallLayout={(id) => void state.handleUninstallLayout(id)}
        onUninstallMod={(id) => void state.handleUninstallMod(id)}
        selectedScope={state.selectedScope}
        workspaceContext={state.workspaceContext}
      />

      <InstalledPluginDrawer
        plugin={activeInstalledPlugin}
        isOpen={Boolean(activeInstalledPlugin)}
        onClose={() => setActivePluginDirId(null)}
        presentation="modal"
        onToggleEnabled={installedPluginsRuntime.toggleEnabled}
        onSidecarAction={installedPluginsRuntime.runSidecar}
        onFetchLogs={installedPluginsRuntime.getLogs}
        onUninstall={async (dirId) => {
          await installedPluginsRuntime.uninstall(dirId);
          setActivePluginDirId(null);
        }}
        onPluginsUpdated={() => void installedPluginsRuntime.refresh(true)}
        agents={pluginCoverage.agents}
        isPluginEnabledForAgent={pluginCoverage.isPluginEnabledForAgent}
        onTogglePluginForAgent={pluginCoverage.togglePluginForAgent}
      />

      <InstallPluginModal
        open={installLocalPluginOpen}
        onClose={() => setInstallLocalPluginOpen(false)}
        presentation="modal"
        onInstallFolder={installedPluginsRuntime.installFolder}
        onInstallGit={installedPluginsRuntime.installGit}
        onInstallArchive={installedPluginsRuntime.installArchive}
      />

      <AddCustomMcpModal
        open={addCustomMcpOpen}
        workspaceId={state.workspaceContext.currentWorkspaceId}
        onClose={() => setAddCustomMcpOpen(false)}
        onInstalled={() => void installedPluginsRuntime.refresh(true)}
      />
    </section>
  );
};
