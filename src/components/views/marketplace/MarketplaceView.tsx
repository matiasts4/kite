import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FolderUp, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { DEFAULT_KITE_TEMPLATE } from '../../../lib/templates/templateSchema';
import { filterLegacyV1InstalledLayouts } from '../../../lib/templates/legacyPacks';
import {
  consumeMarketplaceHint,
  OPEN_MARKETPLACE_EVENT,
  type OpenMarketplaceDetail,
} from '../../../lib/marketplaceNav';
import { getLocalizedModMeta } from '../../../lib/mods/modLocalization';
import type { ModCategory } from '../../../lib/mods/modTypes';
import type { CharacterPackCategory } from '../../../lib/ipc/characterPackCatalog';
import type { WallpaperCategory } from '../../../lib/ipc/wallpaperCatalog';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { BUILT_IN_CANINE_ARCHETYPE_META } from '../../../lib/pack/characterPackRegistry';
import { applyBackdropPresetGlobally } from '../../../lib/theme/wallpaperRegistry';
import { readThemeCustomizations, type BackdropPresetId } from '../../../lib/themeCustomizations';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import { GalleryQuickPreviewModal } from '../settings/GalleryQuickPreviewModal';
import {
  DefaultTemplateCard,
  InstalledTemplateCard,
  LayoutScopeBar,
  formatBytes,
} from '../settings/TemplateMarketplaceCards';
import { ModsPillarView } from '../settings/ModGalleryCards';
import { matchesModFilters, type ModCategoryFilter, type ModRegionFilter } from '../settings/ModGalleryToolbar';
import { useGalleryMarketplaceState } from './useGalleryMarketplaceState';
import { MarketplaceLayoutTile, MarketplaceModTile } from './MarketplaceVisualCard';
import { MarketplaceCharacterTile } from './MarketplaceCharacterTile';
import { MarketplaceWallpaperTile } from './MarketplaceWallpaperTile';
import { PluginCatalogTab } from '../plugins/PluginCatalogTab';
import { InstalledPluginCard } from '../plugins/InstalledPluginCard';
import { InstalledPluginDrawer } from '../plugins/InstalledPluginDrawer';
import { InstallPluginModal } from '../plugins/InstallPluginModal';
import { AddCustomMcpModal } from '../plugins/AddCustomMcpModal';
import { useInstalledPlugins } from '../plugins/useInstalledPlugins';
import { useAgentPluginCoverage } from '../plugins/useAgentPluginCoverage';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import './marketplace-view.css';

type LayoutTagFilter = 'all' | 'board' | 'code' | 'review' | 'focus' | 'swarm';
type CharacterCategoryFilter = 'all' | CharacterPackCategory;
type WallpaperCategoryFilter = 'all' | WallpaperCategory;
type SortOrder = 'featured' | 'name' | 'size';

const WALLPAPER_CATEGORY_FILTERS: ReadonlyArray<{
  id: WallpaperCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterWallCatAll' },
  { id: 'atmospheric', labelKey: 'mktFilterWallCatAtmospheric' },
  { id: 'cosmos', labelKey: 'mktFilterWallCatCosmos' },
  { id: 'nature', labelKey: 'mktFilterWallCatNature' },
  { id: 'pack', labelKey: 'mktFilterWallCatPack' },
  { id: 'light', labelKey: 'mktFilterWallCatLight' },
];

const CHARACTER_CATEGORY_FILTERS: ReadonlyArray<{
  id: CharacterCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterCharCatAll' },
  { id: 'anime', labelKey: 'mktFilterCharCatAnime' },
  { id: 'monsters', labelKey: 'mktFilterCharCatMonsters' },
  { id: 'pets', labelKey: 'mktFilterCharCatPets' },
  { id: 'scifi', labelKey: 'mktFilterCharCatScifi' },
  { id: 'figurines', labelKey: 'mktFilterCharCatFigurines' },
  { id: 'fantasy', labelKey: 'mktFilterCharCatFantasy' },
];

const BUILT_IN_CHARACTER_CARDS = [
  {
    id: 'pack',
    name: 'The Pack',
    author: 'Kite Studio',
    description: '7 sculpted 3/4 canine guardians across all Kite archetypes.',
    category: 'pets' as CharacterPackCategory,
    frameWidth: 48,
    frameHeight: 48,
    archetypes: BUILT_IN_CANINE_ARCHETYPE_META,
  },
  {
    id: 'prowl',
    name: 'Pack · Side Prowl',
    author: 'Kite Studio',
    description: '7 animated 4-legged side-prowl canine guardians.',
    category: 'pets' as CharacterPackCategory,
    frameWidth: 64,
    frameHeight: 48,
    archetypes: BUILT_IN_CANINE_ARCHETYPE_META,
  },
] as const;

const LAYOUT_FILTERS: ReadonlyArray<{
  id: LayoutTagFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterLayoutAll' },
  { id: 'board', labelKey: 'mktFilterLayoutBoard' },
  { id: 'code', labelKey: 'mktFilterLayoutCode' },
  { id: 'review', labelKey: 'mktFilterLayoutReview' },
  { id: 'focus', labelKey: 'mktFilterLayoutFocus' },
  { id: 'swarm', labelKey: 'mktFilterLayoutSwarm' },
];

const MOD_CATEGORY_FILTERS: ReadonlyArray<{
  id: ModCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterModCatAll' },
  { id: 'workflow', labelKey: 'mktFilterModCatWorkflow' },
  { id: 'telemetry', labelKey: 'mktFilterModCatTelemetry' },
  { id: 'navigation', labelKey: 'mktFilterModCatNavigation' },
  { id: 'extension', labelKey: 'mktFilterModCatExtension' },
];

const SORT_ROW_KEYS: ReadonlyArray<{
  id: SortOrder;
  titleKey: BrowserMarketplacePanelsMessageKey;
  detailKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'featured', titleKey: 'mktSortFeaturedTitle', detailKey: 'mktSortFeaturedDetail' },
  { id: 'name', titleKey: 'mktSortNameTitle', detailKey: 'mktSortNameDetail' },
  { id: 'size', titleKey: 'mktSortSizeTitle', detailKey: 'mktSortSizeDetail' },
];

const MOD_REGION_FILTERS: ReadonlyArray<{
  id: ModRegionFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterModRegionAll' },
  { id: 'titlebar', labelKey: 'mktFilterModRegionTitlebar' },
  { id: 'dock', labelKey: 'mktFilterModRegionDock' },
  { id: 'sidebar', labelKey: 'mktFilterModRegionSidebar' },
  { id: 'status-bar', labelKey: 'mktFilterModRegionStatusBar' },
  { id: 'composer', labelKey: 'mktFilterModRegionComposer' },
];

function matchesLayoutTagFilter(tags: readonly string[], id: string, filter: LayoutTagFilter): boolean {
  if (filter === 'all') return true;
  const hay = `${id} ${tags.join(' ')}`.toLowerCase();
  if (filter === 'board') return /board|kanban|plans|mission/.test(hay);
  if (filter === 'code') return /code|ide|workbench|cockpit/.test(hay);
  if (filter === 'review') return /review|diff|threads|inbox/.test(hay);
  if (filter === 'focus') return /focus|zen|studio|reading/.test(hay);
  if (filter === 'swarm') return /swarm|agent|mission|multi/.test(hay);
  return true;
}

export interface MarketplaceViewProps {
  onClose: () => void;
}

export const MarketplaceView: React.FC<MarketplaceViewProps> = ({ onClose }) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const { t: tPlugins } = useMessages(routinesPluginsNotificationsMessages);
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
    [state.installedLayouts]
  );

  const galleryLayoutPreviewIds = useMemo(
    () => [
      ...(galleryLayoutCards.includeDefault ? [DEFAULT_KITE_TEMPLATE.id] : []),
      ...galleryLayoutCards.entries.map((entry) => entry.id),
    ],
    [galleryLayoutCards]
  );

  const officialBuiltInMods = useMemo(
    () => state.availableMods.filter((entry) => entry.origin === 'built-in'),
    [state.availableMods]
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
          modCategoryFilter
        )
      )
      .map((entry) => {
        const localized = getLocalizedModMeta(
          entry.manifest.id,
          entry.manifest.name,
          entry.manifest.description,
          locale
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
          modCategoryFilter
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
    [filteredGalleryMods]
  );

  const installedCharacterIdSet = useMemo(
    () => new Set(state.installedCharacterRuntimes.map((r) => r.dto.id)),
    [state.installedCharacterRuntimes]
  );

  const filteredGalleryCharacters = useMemo(() => {
    const builtins = BUILT_IN_CHARACTER_CARDS.filter((card) => {
      if (charCategoryFilter !== 'all' && card.category !== charCategoryFilter) return false;
      if (!normalizedQuery) return true;
      const hay = `${card.name} ${card.id} ${card.description} canine wolf pack`.toLowerCase();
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

    const catalogItems = (state.characterCatalog?.entries ?? [])
      .filter((entry) => {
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

    const merged = [...builtins, ...catalogItems];
    if (sortOrder === 'name') return merged.sort((a, b) => a.name.localeCompare(b.name));
    if (sortOrder === 'size') return merged.sort((a, b) => a.sizeBytes - b.sizeBytes);
    return merged;
  }, [state.characterCatalog, installedCharacterIdSet, charCategoryFilter, normalizedQuery, sortOrder]);

  const installedWallpaperIdSet = useMemo(
    () => new Set(state.installedWallpaperRuntimes.map((r) => r.dto.id)),
    [state.installedWallpaperRuntimes]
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
      return items.sort(
        (a, b) => (a.entry.downloadSizeBytes || 0) - (b.entry.downloadSizeBytes || 0),
      );
    }
    return items;
  }, [state.wallpaperCatalog, installedWallpaperIdSet, wallCategoryFilter, normalizedQuery, sortOrder]);

  const pluginCount = pluginCatalogSummary.total;
  const installedPluginCount = installedPluginsRuntime.plugins.length;
  const layoutCount = (state.layoutCatalog?.entries.length ?? 0) + 1;
  const installedLayoutCount = state.installedLayouts.length + 1;
  const modCount = officialBuiltInMods.length + (state.modCatalog?.entries.length ?? 0);
  const installedModCount = state.availableMods.length;
  const characterCount = BUILT_IN_CHARACTER_CARDS.length + (state.characterCatalog?.entries.length ?? 0);
  const installedCharacterCount = BUILT_IN_CHARACTER_CARDS.length + state.installedCharacterRuntimes.length;
  const wallpaperCount = state.wallpaperCatalog?.entries.length ?? 0;
  const installedWallpaperCount = state.installedWallpaperRuntimes.length;
  const activeInstalledPlugin = useMemo(
    () => installedPluginsRuntime.plugins.find((p) => p.dirId === activePluginDirId) ?? null,
    [installedPluginsRuntime.plugins, activePluginDirId]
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
          <header className="mkt-hero">
            <div className="mkt-hero__left">
              <div className="mkt-hero__top-row">
                <button
                  type="button"
                  className="mkt-back-btn"
                  data-testid="marketplace-back-btn"
                  onClick={onClose}
                >
                  <ArrowLeft aria-hidden="true" size={14} />
                  <span>{t('mktBackToWorkspace')}</span>
                </button>
                <span className="mkt-footprint-pill" data-testid="marketplace-footprint-pill">
                  {footprintBytes > 0
                    ? t('mktFootprintOnDisk', { size: formatBytes(footprintBytes) })
                    : t('mktFootprintZero')}
                </span>
              </div>
              <h1 className="mkt-hero__title">{t('mktHeroTitle')}</h1>
              <p className="mkt-hero__tagline">
                {state.pillar === 'plugins'
                  ? t('mktHeroTaglinePlugins')
                  : state.pillar === 'layouts'
                    ? t('mktHeroTaglineLayouts')
                    : state.pillar === 'characters'
                      ? t('mktHeroTaglineCharacters')
                      : state.pillar === 'wallpapers'
                        ? t('mktHeroTaglineWallpapers')
                        : t('mktHeroTaglineMods')}
              </p>
            </div>

            <div className="mkt-hero__right">
              <p className="mkt-hero__copy">
                {state.pillar === 'plugins'
                  ? t('mktHeroCopyPlugins')
                  : state.pillar === 'layouts'
                    ? t('mktHeroCopyLayouts')
                    : state.pillar === 'characters'
                      ? t('mktHeroCopyCharacters')
                      : state.pillar === 'wallpapers'
                        ? t('mktHeroCopyWallpapers')
                        : t('mktHeroCopyMods')}
              </p>
              <div className="mkt-hero__actions">
                <button
                  type="button"
                  className="secondary-button mkt-refresh-btn"
                  data-testid="marketplace-refresh-btn"
                  disabled={isLoading}
                  onClick={handleRefreshMarketplace}
                >
                  <RefreshCw aria-hidden="true" className={isLoading ? 'mkt-spin' : undefined} size={13} />
                  <span>{t('commonRefresh')}</span>
                </button>
              </div>
            </div>
          </header>

          {/* Tier 1: Pillar Tabs (5-Pillar Unified Kite Marketplace) */}
          <div className="mkt-tier1" role="tablist" aria-label={t('mktExtensionTypeAria')}>
            <button
              aria-selected={state.pillar === 'plugins'}
              className={`mkt-pillar-tab${state.pillar === 'plugins' ? ' mkt-pillar-tab--active' : ''}`}
              data-testid="marketplace-pillar-plugins"
              onClick={() => {
                state.setPillar('plugins');
                setQuery('');
              }}
              role="tab"
              type="button"
            >
              <span>{t('mktTabPlugins')}</span>
              <span className="mkt-tab-count">{pluginCount}</span>
            </button>
            <button
              aria-selected={state.pillar === 'mods'}
              className={`mkt-pillar-tab${state.pillar === 'mods' ? ' mkt-pillar-tab--active' : ''}`}
              data-testid="marketplace-pillar-mods"
              onClick={() => {
                state.setPillar('mods');
                setQuery('');
              }}
              role="tab"
              type="button"
            >
              <span>{t('mktTabMods')}</span>
              <span className="mkt-tab-count">{modCount}</span>
            </button>
            <button
              aria-selected={state.pillar === 'layouts'}
              className={`mkt-pillar-tab${state.pillar === 'layouts' ? ' mkt-pillar-tab--active' : ''}`}
              data-testid="marketplace-pillar-layouts"
              onClick={() => {
                state.setPillar('layouts');
                setQuery('');
              }}
              role="tab"
              type="button"
            >
              <span>{t('mktTabLayouts')}</span>
              <span className="mkt-tab-count">{layoutCount}</span>
            </button>
            <button
              aria-selected={state.pillar === 'characters'}
              className={`mkt-pillar-tab${state.pillar === 'characters' ? ' mkt-pillar-tab--active' : ''}`}
              data-testid="marketplace-pillar-characters"
              onClick={() => {
                state.setPillar('characters');
                setQuery('');
              }}
              role="tab"
              type="button"
            >
              <span>{t('mktTabCharacters')}</span>
              <span className="mkt-tab-count">{characterCount}</span>
            </button>
            <button
              aria-selected={state.pillar === 'wallpapers'}
              className={`mkt-pillar-tab${state.pillar === 'wallpapers' ? ' mkt-pillar-tab--active' : ''}`}
              data-testid="marketplace-pillar-wallpapers"
              onClick={() => {
                state.setPillar('wallpapers');
                setQuery('');
              }}
              role="tab"
              type="button"
            >
              <span>{t('mktTabWallpapers')}</span>
              <span className="mkt-tab-count">{wallpaperCount}</span>
            </button>
          </div>

          {/* Tier 2: Source Sub-tabs + Search + Sort */}
          <div className="mkt-tier2">
            <div className="mkt-source-tabs" role="tablist" aria-label={t('mktCatalogViewAria')}>
              <button
                aria-selected={state.subTab === 'gallery'}
                className={`mkt-source-tab${state.subTab === 'gallery' ? ' mkt-source-tab--active' : ''}`}
                data-testid="marketplace-subtab-gallery"
                onClick={() => state.setSubTab('gallery')}
                role="tab"
                type="button"
              >
                <span>{t('mktSubTabExplore')}</span>
                <span className="mkt-tab-count">
                  {state.pillar === 'plugins'
                    ? pluginCount
                    : state.pillar === 'layouts'
                      ? layoutCount
                      : state.pillar === 'characters'
                        ? characterCount
                        : state.pillar === 'wallpapers'
                          ? wallpaperCount
                          : modCount}
                </span>
              </button>
              <button
                aria-selected={state.subTab === 'installed'}
                className={`mkt-source-tab${state.subTab === 'installed' ? ' mkt-source-tab--active' : ''}`}
                data-testid="marketplace-subtab-installed"
                onClick={() => state.setSubTab('installed')}
                role="tab"
                type="button"
              >
                <span>{t('mktSubTabInstalled')}</span>
                <span className="mkt-tab-count">
                  {state.pillar === 'plugins'
                    ? installedPluginCount
                    : state.pillar === 'layouts'
                      ? installedLayoutCount
                      : state.pillar === 'characters'
                        ? installedCharacterCount
                        : state.pillar === 'wallpapers'
                          ? installedWallpaperCount
                          : installedModCount}
                </span>
              </button>
            </div>

            {state.subTab === 'gallery' && (
              <div className="mkt-controls">
                <label className="mkt-search">
                  <Search aria-hidden="true" className="mkt-search__icon" size={13} />
                  <input
                    ref={searchInputRef}
                    aria-label={
                      state.pillar === 'plugins'
                        ? t('mktSearchPluginsAria')
                        : state.pillar === 'layouts'
                          ? t('mktSearchLayoutsAria')
                          : state.pillar === 'characters'
                            ? t('mktSearchCharactersAria')
                            : state.pillar === 'wallpapers'
                              ? t('mktSearchWallpapersAria')
                              : t('mktSearchModsAria')
                    }
                    className="mkt-search__input"
                    data-testid="marketplace-search-input"
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      state.pillar === 'plugins'
                        ? t('mktSearchPluginsPlaceholder')
                        : state.pillar === 'layouts'
                          ? t('mktSearchLayoutsPlaceholder')
                          : state.pillar === 'characters'
                            ? t('mktSearchCharactersPlaceholder')
                            : state.pillar === 'wallpapers'
                              ? t('mktSearchWallpapersPlaceholder')
                              : t('mktSearchModsPlaceholder')
                    }
                    type="search"
                    value={query}
                  />
                  {query ? (
                    <button
                      aria-label={t('commonClearSearch')}
                      className="mkt-search__clear"
                      onClick={() => setQuery('')}
                      type="button"
                    >
                      <X size={12} />
                    </button>
                  ) : (
                    <kbd aria-hidden="true" className="mkt-search__kbd">/</kbd>
                  )}
                </label>

                {state.pillar !== 'plugins' ? (
                  <div data-testid="marketplace-sort-select">
                    <SelectMenu
                      className="mkt-sort-select"
                      label={t('mktSortGalleryLabel')}
                      minWidth={210}
                      onSelect={(next) => setSortOrder(next as SortOrder)}
                      panelTitle={t('mktSortGalleryLabel')}
                      rows={sortRows}
                      triggerLabel={
                        sortOrder === 'name'
                          ? t('mktSortNameTitle')
                          : sortOrder === 'size'
                            ? t('mktSortSizeTitle')
                            : t('mktSortFeaturedTitle')
                      }
                      value={sortOrder}
                      variant="field"
                    />
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* Slim Filter Chips (Gallery mode) */}
          {state.subTab === 'gallery' && state.pillar === 'layouts' && (
            <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterLayoutsAria')}>
              {LAYOUT_FILTERS.map((chip) => (
                <button
                  key={chip.id}
                  aria-pressed={layoutFilter === chip.id}
                  className={`mkt-chip${layoutFilter === chip.id ? ' mkt-chip--active' : ''}`}
                  data-testid={`marketplace-layout-filter-${chip.id}`}
                  onClick={() => setLayoutFilter(chip.id)}
                  type="button"
                >
                  {t(chip.labelKey)}
                </button>
              ))}
            </div>
          )}

          {state.subTab === 'gallery' && state.pillar === 'mods' && (
            <div className="mkt-filter-bar mkt-filter-bar--split">
              <div className="mkt-filter-group" role="group" aria-label={t('mktFilterModCatAria')}>
                {MOD_CATEGORY_FILTERS.map((chip) => (
                  <button
                    key={chip.id}
                    aria-pressed={modCategoryFilter === chip.id}
                    className={`mkt-chip${modCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
                    data-testid={`marketplace-mod-cat-${chip.id}`}
                    onClick={() => setModCategoryFilter(chip.id)}
                    type="button"
                  >
                    {t(chip.labelKey)}
                  </button>
                ))}
              </div>
              <div className="mkt-filter-group" role="group" aria-label={t('mktFilterModRegionAria')}>
                {MOD_REGION_FILTERS.map((chip) => (
                  <button
                    key={chip.id}
                    aria-pressed={modRegionFilter === chip.id}
                    className={`mkt-chip${modRegionFilter === chip.id ? ' mkt-chip--active' : ''}`}
                    data-testid={`marketplace-mod-region-${chip.id}`}
                    onClick={() => setModRegionFilter(chip.id)}
                    type="button"
                  >
                    {t(chip.labelKey)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {state.subTab === 'gallery' && state.pillar === 'characters' && (
            <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterCharCatAria')}>
              {CHARACTER_CATEGORY_FILTERS.map((chip) => (
                <button
                  key={chip.id}
                  aria-pressed={charCategoryFilter === chip.id}
                  className={`mkt-chip${charCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
                  data-testid={`marketplace-char-cat-${chip.id}`}
                  onClick={() => setCharCategoryFilter(chip.id)}
                  type="button"
                >
                  {t(chip.labelKey)}
                </button>
              ))}
            </div>
          )}

          {state.subTab === 'gallery' && state.pillar === 'wallpapers' && (
            <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterWallCatAria')}>
              {WALLPAPER_CATEGORY_FILTERS.map((chip) => (
                <button
                  key={chip.id}
                  aria-pressed={wallCategoryFilter === chip.id}
                  className={`mkt-chip${wallCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
                  data-testid={`marketplace-wall-cat-${chip.id}`}
                  onClick={() => setWallCategoryFilter(chip.id)}
                  type="button"
                >
                  {t(chip.labelKey)}
                </button>
              ))}
            </div>
          )}

          {state.actionError && (
            <div className="mkt-banner mkt-banner--error" role="alert">
              <span>{state.actionError}</span>
              <button
                aria-label={t('mktDismissErrorAria')}
                className="mkt-banner__close"
                onClick={() => state.setActionError(null)}
                type="button"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {state.fallbackNotice && (
            <div className="mkt-banner" role="status">
              <span>{state.fallbackNotice}</span>
              <button
                aria-label={t('mktDismissNoticeAria')}
                className="mkt-banner__close"
                onClick={state.clearFallbackNotice}
                type="button"
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* MAIN CONTENT BODY */}
          {state.pillar === 'plugins' && state.subTab === 'gallery' && (
            <div data-testid="marketplace-plugins-catalog">
              <PluginCatalogTab
                workspaceId={state.workspaceContext.currentWorkspaceId}
                externalSearchQuery={query}
                hideInternalSearch
                externalRefreshToken={pluginRefreshToken}
                onSummaryChange={setPluginCatalogSummary}
                onInstalled={() => void installedPluginsRuntime.refresh(true)}
              />
            </div>
          )}

          {state.pillar === 'plugins' && state.subTab === 'installed' && (
            <div className="mkt-installed-wrap" data-testid="marketplace-installed-plugins">
              <div className="plugin-toolbar__row">
                <button
                  type="button"
                  className="primary-button plugin-install-btn"
                  onClick={() => setAddCustomMcpOpen(true)}
                >
                  <span>+ {tPlugins('pluginsAddCustomMcpBtn')}</span>
                </button>
                <button
                  type="button"
                  className="secondary-button plugin-refresh-btn"
                  onClick={() => setInstallLocalPluginOpen(true)}
                >
                  <span>{tPlugins('pluginsInstallExtensionBtn')}</span>
                </button>
              </div>
              {installedPluginsRuntime.plugins.length === 0 ? (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktInstalledPluginsEmpty')}</p>
                  <button
                    className="primary-button"
                    onClick={() => state.setSubTab('gallery')}
                    type="button"
                  >
                    {t('mktExplorePluginsBtn')}
                  </button>
                </div>
              ) : (
                <div className="installed-plugin-grid">
                  {installedPluginsRuntime.plugins.map((plugin) => (
                    <InstalledPluginCard
                      key={plugin.dirId}
                      plugin={plugin}
                      onOpenDetails={(item) => setActivePluginDirId(item.dirId)}
                      onToggleEnabled={installedPluginsRuntime.toggleEnabled}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {state.pillar === 'layouts' && state.subTab === 'gallery' && (
            <div className="mkt-grid" data-testid="marketplace-layouts-grid">
              {galleryLayoutCards.includeDefault && (
                <MarketplaceLayoutTile
                  author="Kite Code"
                  badge={
                    state.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id)
                      ? t('mktBadgeActive')
                      : t('mktBadgeBuiltIn')
                  }
                  badgeTone={state.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id) ? 'active' : 'official'}
                  id={DEFAULT_KITE_TEMPLATE.id}
                  layout={DEFAULT_KITE_TEMPLATE.layout}
                  metaPill={t('mktMetaBase')}
                  name={DEFAULT_KITE_TEMPLATE.name}
                  onOpenDetail={() =>
                    state.openQuickPreview('layouts-catalog', galleryLayoutPreviewIds, DEFAULT_KITE_TEMPLATE.id)
                  }
                  previewImageSha256={DEFAULT_KITE_TEMPLATE.preview.previewImageSha256}
                  previewImageUrl={DEFAULT_KITE_TEMPLATE.preview.previewImageUrl}
                  previewImages={DEFAULT_KITE_TEMPLATE.preview.previewImages}
                  subtitle={t('mktDefaultLayoutSubtitle')}
                  swatches={DEFAULT_KITE_TEMPLATE.preview.swatches}
                  wireframe={{}}
                />
              )}

              {galleryLayoutCards.entries.map((entry) => {
                const isActive = state.isLayoutActiveForScope(entry.id);
                const badge = isActive
                  ? t('mktBadgeActive')
                  : entry.updateAvailable
                    ? t('mktBadgeUpdate')
                    : entry.installed
                      ? t('mktBadgeInstalled')
                      : null;
                const badgeTone = isActive
                  ? 'active'
                  : entry.updateAvailable
                    ? 'update'
                    : 'installed';
                const subtitle =
                  entry.tags.slice(0, 2).join(' · ') || t('mktCatalogLayoutFallbackSubtitle');
                return (
                  <MarketplaceLayoutTile
                    key={entry.id}
                    author={entry.author || 'Kite Code'}
                    badge={badge}
                    badgeTone={badgeTone}
                    id={entry.id}
                    layout={state.manifestById.get(entry.id)?.layout}
                    metaPill={formatBytes(entry.downloadSizeBytes)}
                    name={entry.name}
                    onOpenDetail={() =>
                      state.openQuickPreview('layouts-catalog', galleryLayoutPreviewIds, entry.id)
                    }
                    previewImageSha256={entry.previewImageSha256}
                    previewImageUrl={entry.previewImageUrl}
                    previewImages={entry.previewImages}
                    subtitle={subtitle}
                    swatches={entry.swatches}
                    wireframe={entry.wireframe}
                  />
                );
              })}

              {!galleryLayoutCards.includeDefault && galleryLayoutCards.entries.length === 0 && (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktEmptyLayouts')}</p>
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setQuery('');
                      setLayoutFilter('all');
                    }}
                    type="button"
                  >
                    {t('commonResetFilters')}
                  </button>
                </div>
              )}
            </div>
          )}

          {state.pillar === 'layouts' && state.subTab === 'installed' && (() => {
            const legacyPacks = filterLegacyV1InstalledLayouts(state.installedLayouts);
            return (
            <div className="mkt-installed-wrap">
              {legacyPacks.length > 0 && (
                <div
                  className="mkt-banner"
                  data-testid="legacy-v1-cleanup-banner"
                  role="status"
                >
                  <span>
                    {t(
                      legacyPacks.length === 1 ? 'mktLegacyBannerOne' : 'mktLegacyBannerMany',
                      {
                        count: legacyPacks.length,
                        names: legacyPacks.map((p) => p.name).join(', '),
                      },
                    )}
                  </span>
                  <button
                    className="secondary-button"
                    data-testid="cleanup-legacy-v1-btn"
                    disabled={state.busyPackId !== null}
                    onClick={() => void state.handleCleanupLegacyLayouts(legacyPacks.map((p) => p.id))}
                    type="button"
                  >
                    {t('mktLegacyCleanupBtn')}
                  </button>
                </div>
              )}
              <LayoutScopeBar
                activeTemplateId={state.activeTemplateId}
                onSelectScope={state.setSelectedScope}
                resolveLayoutName={state.resolveLayoutName}
                scopeBindings={state.scopeBindings}
                selectedScope={state.selectedScope}
                workspaceContext={state.workspaceContext}
              />
              <div className="mkt-installed-grid" data-testid="marketplace-installed-layouts-grid">
                <DefaultTemplateCard
                  applyLabel={
                    state.selectedScope === 'global'
                      ? t('mktResetToDefault')
                      : t('mktApplyDefault')
                  }
                  busy={state.busyPackId !== null}
                  isActive={state.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id)}
                  onApply={() => void state.handleApplyLayout(DEFAULT_KITE_TEMPLATE.id)}
                  onImageError={state.markImageFailed}
                  onQuickPreview={() =>
                    state.openQuickPreview('layouts-installed', installedLayoutIds, DEFAULT_KITE_TEMPLATE.id)
                  }
                />
                {state.installedLayouts.map((pack) => (
                  <InstalledTemplateCard
                    key={pack.id}
                    catalogEntry={state.layoutCatalogById.get(pack.id) ?? null}
                    hasUpdate={Boolean(state.layoutCatalogById.get(pack.id)?.updateAvailable)}
                    imageFailed={Boolean(state.failedImages[pack.id])}
                    isActive={state.isLayoutActiveForScope(pack.id)}
                    isBusy={state.busyPackId === pack.id}
                    manifest={state.manifestById.get(pack.id) ?? null}
                    onApply={(id, optIns) => void state.handleApplyLayout(id, optIns)}
                    onChangeOptIns={(next) => state.setOptInsForLayout(pack.id, next)}
                    onImageError={state.markImageFailed}
                    onPreview={(id, name) => void state.handlePreviewInstalledLayout(id, name)}
                    onQuickPreview={() =>
                      state.openQuickPreview('layouts-installed', installedLayoutIds, pack.id)
                    }
                    onUninstall={(id) => void state.handleUninstallLayout(id)}
                    onUpdate={(item) => {
                      const entry = state.layoutCatalogById.get(item.id);
                      if (entry) void state.handleInstallLayout(entry, false);
                    }}
                    optIns={state.getOptInsForLayout(pack.id)}
                    pack={pack}
                  />
                ))}
              </div>
            </div>
            );
          })()}

          {state.pillar === 'mods' && state.subTab === 'gallery' && (
            <div className="mkt-grid" data-testid="marketplace-mods-grid">
              {filteredGalleryMods.map((item) => {
                const badge =
                  item.kind === 'builtin'
                    ? item.isEnabled
                      ? t('mktBadgeActive')
                      : t('mktBadgeOfficial')
                    : item.hasUpdate
                      ? t('mktBadgeUpdate')
                      : item.isEnabled
                        ? t('mktBadgeActive')
                        : item.isInstalled
                          ? t('mktBadgeInstalled')
                          : null;
                const badgeTone =
                  item.isEnabled
                    ? 'active'
                    : item.kind === 'builtin'
                      ? 'official'
                      : item.hasUpdate
                        ? 'update'
                        : 'installed';
                return (
                  <MarketplaceModTile
                    key={item.id}
                    allowedRegions={item.allowedRegions}
                    allowedSlots={item.allowedSlots}
                    author={item.author}
                    badge={badge}
                    badgeTone={badgeTone}
                    category={item.category}
                    defaultRegion={item.defaultRegion}
                    defaultSlots={item.defaultSlots}
                    iconName={item.iconName}
                    id={item.id}
                    name={item.name}
                    onOpenDetail={() =>
                      state.openQuickPreview(
                        item.kind === 'builtin' ? 'mods-installed' : 'mods-catalog',
                        item.kind === 'builtin'
                          ? officialBuiltInMods.map((m) => m.manifest.id)
                          : galleryModPreviewIds.filter((id) => state.modCatalogById.has(id)),
                        item.id
                      )
                    }
                    previewImageSha256={item.previewImageSha256}
                    previewImageUrl={item.previewImageUrl}
                    previewImages={item.previewImages}
                    runtimeKind={item.runtimeKind}
                  />
                );
              })}

              {filteredGalleryMods.length === 0 && (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktEmptyMods')}</p>
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setQuery('');
                      setModCategoryFilter('all');
                      setModRegionFilter('all');
                    }}
                    type="button"
                  >
                    {t('commonResetFilters')}
                  </button>
                </div>
              )}
            </div>
          )}

          {state.pillar === 'characters' && state.subTab === 'gallery' && (
            <div className="mkt-grid" data-testid="marketplace-characters-grid">
              {filteredGalleryCharacters.map((item) => (
                <MarketplaceCharacterTile
                  key={item.id}
                  archetypes={item.archetypes}
                  author={item.author}
                  builtIn={item.kind === 'builtin'}
                  busy={state.busyPackId === item.id}
                  category={item.category}
                  description={item.description}
                  frameHeight={item.frameHeight}
                  frameWidth={item.frameWidth}
                  id={item.id}
                  installed={item.installed}
                  isActive={activePixelPreset === item.id}
                  name={item.name}
                  onApply={() => setActivePixelPreset(item.id)}
                  onInstall={
                    item.catalogEntry
                      ? () => void state.handleInstallCharacterPack(item.catalogEntry!, true)
                      : undefined
                  }
                  onUninstall={
                    item.kind === 'catalog'
                      ? () => void state.handleUninstallCharacterPack(item.id)
                      : undefined
                  }
                  previewImageSha256={item.previewImageSha256}
                  previewImageUrl={item.previewImageUrl}
                  sizeBytes={item.sizeBytes}
                  updateAvailable={item.updateAvailable}
                />
              ))}

              {filteredGalleryCharacters.length === 0 && (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktEmptyCharacters')}</p>
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setQuery('');
                      setCharCategoryFilter('all');
                    }}
                    type="button"
                  >
                    {t('commonResetFilters')}
                  </button>
                </div>
              )}
            </div>
          )}

          {state.pillar === 'characters' && state.subTab === 'installed' && (
            <div className="mkt-installed-wrap">
              <form
                className="mkt-char-sideload-bar"
                onSubmit={(e) => void handleSideloadLocalCharacterSubmit(e)}
              >
                <span className="mkt-char-sideload-bar__hint">{t('mktCharSideloadHint')}</span>
                <div className="mkt-char-sideload-bar__controls">
                  <input
                    type="text"
                    className="ui-field mkt-char-sideload-bar__input"
                    data-testid="marketplace-char-sideload-input"
                    placeholder="C:\path\to\my-character-pack"
                    value={sideloadCharPath}
                    onChange={(e) => setSideloadCharPath(e.target.value)}
                    disabled={state.busyPackId !== null || !isTauriEnvironment()}
                  />
                  <button
                    type="submit"
                    className="secondary-button mkt-char-btn"
                    data-testid="marketplace-char-sideload-btn"
                    disabled={
                      state.busyPackId !== null ||
                      !isTauriEnvironment() ||
                      sideloadCharPath.trim().length === 0
                    }
                  >
                    <FolderUp aria-hidden="true" size={13} />
                    <span>{t('mktCharSideloadBtn')}</span>
                  </button>
                </div>
              </form>
              <div className="mkt-grid" data-testid="marketplace-installed-characters-grid">
                {BUILT_IN_CHARACTER_CARDS.map((card) => (
                  <MarketplaceCharacterTile
                    key={card.id}
                    archetypes={card.archetypes}
                    author={card.author}
                    builtIn
                    category={card.category}
                    description={card.description}
                    frameHeight={card.frameHeight}
                    frameWidth={card.frameWidth}
                    id={card.id}
                    installed
                    isActive={activePixelPreset === card.id}
                    name={card.name}
                    onApply={() => setActivePixelPreset(card.id)}
                  />
                ))}
                {state.installedCharacterRuntimes.map((runtime) => {
                  const catEntry = state.characterCatalogById.get(runtime.dto.id);
                  return (
                    <MarketplaceCharacterTile
                      key={runtime.dto.id}
                      archetypes={runtime.dto.archetypes}
                      author={runtime.dto.author}
                      busy={state.busyPackId === runtime.dto.id}
                      category={runtime.dto.category}
                      description={runtime.dto.description}
                      frameHeight={runtime.dto.frameHeight}
                      frameWidth={runtime.dto.frameWidth}
                      id={runtime.dto.id}
                      installed
                      isActive={activePixelPreset === runtime.dto.id}
                      name={runtime.dto.name}
                      onApply={() => setActivePixelPreset(runtime.dto.id)}
                      onInstall={
                        catEntry && catEntry.updateAvailable
                          ? () => void state.handleInstallCharacterPack(catEntry, false)
                          : undefined
                      }
                      onUninstall={() => void state.handleUninstallCharacterPack(runtime.dto.id)}
                      previewImageSha256={catEntry?.previewImageSha256 ?? null}
                      previewImageUrl={catEntry?.previewImageUrl ?? null}
                      sizeBytes={runtime.dto.diskSizeBytes}
                      updateAvailable={Boolean(catEntry?.updateAvailable)}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {state.pillar === 'wallpapers' && state.subTab === 'gallery' && (
            <div className="mkt-grid" data-testid="marketplace-wallpapers-grid">
              {filteredGalleryWallpapers.map(({ entry, installed }) => (
                <MarketplaceWallpaperTile
                  key={entry.id}
                  author={entry.author || 'Kite Studio'}
                  busy={state.busyPackId === entry.id}
                  category={entry.category}
                  description={entry.description}
                  height={entry.height}
                  id={entry.id}
                  installed={installed}
                  isActive={activeBackdropPreset === entry.id}
                  name={entry.name}
                  onApply={() => applyBackdropPresetGlobally(entry.id)}
                  onInstall={() => void state.handleInstallWallpaper(entry, true)}
                  onUninstall={() => void state.handleUninstallWallpaper(entry.id)}
                  previewGradient={entry.previewGradient}
                  previewImageSha256={entry.previewImageSha256 ?? null}
                  previewImageUrl={entry.previewImageUrl ?? null}
                  sizeBytes={entry.downloadSizeBytes || 0}
                  tone={entry.tone}
                  updateAvailable={entry.updateAvailable}
                  width={entry.width}
                />
              ))}

              {filteredGalleryWallpapers.length === 0 && (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktEmptyWallpapers')}</p>
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setQuery('');
                      setWallCategoryFilter('all');
                    }}
                    type="button"
                  >
                    {t('commonResetFilters')}
                  </button>
                </div>
              )}
            </div>
          )}

          {state.pillar === 'wallpapers' && state.subTab === 'installed' && (
            <div className="mkt-installed-wrap">
              <form
                className="mkt-char-sideload-bar"
                onSubmit={(e) => void handleSideloadLocalWallpaperSubmit(e)}
              >
                <span className="mkt-char-sideload-bar__hint">{t('mktWallSideloadHint')}</span>
                <div className="mkt-char-sideload-bar__controls">
                  <input
                    type="text"
                    className="ui-field mkt-char-sideload-bar__input"
                    data-testid="marketplace-wall-sideload-input"
                    placeholder="C:\path\to\my-wallpaper"
                    value={sideloadWallPath}
                    onChange={(e) => setSideloadWallPath(e.target.value)}
                    disabled={state.busyPackId !== null || !isTauriEnvironment()}
                  />
                  <button
                    type="submit"
                    className="secondary-button mkt-char-btn"
                    data-testid="marketplace-wall-sideload-btn"
                    disabled={
                      state.busyPackId !== null ||
                      !isTauriEnvironment() ||
                      sideloadWallPath.trim().length === 0
                    }
                  >
                    <FolderUp aria-hidden="true" size={13} />
                    <span>{t('mktWallSideloadBtn')}</span>
                  </button>
                </div>
              </form>
              {state.installedWallpaperRuntimes.length === 0 ? (
                <div className="mkt-empty">
                  <Sparkles aria-hidden="true" size={18} />
                  <p>{t('mktWallEmptyInstalled')}</p>
                </div>
              ) : (
                <div className="mkt-grid" data-testid="marketplace-installed-wallpapers-grid">
                  {state.installedWallpaperRuntimes.map((runtime) => {
                    const catEntry = state.wallpaperCatalogById.get(runtime.dto.id);
                    return (
                      <MarketplaceWallpaperTile
                        key={runtime.dto.id}
                        author={runtime.dto.author}
                        busy={state.busyPackId === runtime.dto.id}
                        category={runtime.dto.category}
                        description={runtime.dto.description}
                        height={runtime.dto.height}
                        id={runtime.dto.id}
                        installed
                        isActive={activeBackdropPreset === runtime.dto.id}
                        name={runtime.dto.name}
                        onApply={() => applyBackdropPresetGlobally(runtime.dto.id)}
                        onInstall={
                          catEntry && catEntry.updateAvailable
                            ? () => void state.handleInstallWallpaper(catEntry, false)
                            : undefined
                        }
                        onUninstall={() => void state.handleUninstallWallpaper(runtime.dto.id)}
                        previewGradient={runtime.dto.previewGradient}
                        previewImageSha256={catEntry?.previewImageSha256 ?? null}
                        previewImageUrl={catEntry?.previewImageUrl ?? null}
                        sizeBytes={runtime.dto.diskSizeBytes}
                        tone={runtime.dto.tone}
                        updateAvailable={Boolean(catEntry?.updateAvailable)}
                        width={runtime.dto.width}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {state.pillar === 'mods' && state.subTab === 'installed' && (
            <div className="mkt-installed-wrap">
              <ModsPillarView
                availableMods={state.availableMods}
                busyPackId={state.busyPackId}
                getModRegion={state.getModRegion}
                installedModSizeById={state.installedModSizeById}
                installedModsLoading={state.installedModsLoading}
                isModEnabled={state.isModEnabled}
                modCatalog={state.modCatalog}
                modCatalogById={state.modCatalogById}
                modCatalogLoading={state.modCatalogLoading}
                onInstallMod={(entry, enableAfter) => void state.handleInstallMod(entry, enableAfter)}
                onQuickPreviewMod={(activeId, orderedIds) =>
                  state.openQuickPreview('mods-installed', orderedIds, activeId)
                }
                onSelectRegion={state.setModRegion}
                onSideloaded={state.handleModSideloaded}
                onToggleMod={state.toggleRegionMod}
                onUninstallMod={(id) => void state.handleUninstallMod(id)}
                subTab="installed"
                workspaceId={state.workspaceContext.currentWorkspaceId}
              />
            </div>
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
