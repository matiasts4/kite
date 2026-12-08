import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { DEFAULT_KITE_TEMPLATE } from '../../../lib/templates/templateSchema';
import { filterLegacyV1InstalledLayouts } from '../../../lib/templates/legacyPacks';
import {
  consumeMarketplaceHint,
  OPEN_MARKETPLACE_EVENT,
  type OpenMarketplaceDetail,
} from '../../../lib/marketplaceNav';
import type { ModCategory } from '../../../lib/mods/modTypes';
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
import './marketplace-view.css';

type LayoutTagFilter = 'all' | 'board' | 'code' | 'review' | 'focus' | 'swarm';
type SortOrder = 'featured' | 'name' | 'size';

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
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const state = useGalleryMarketplaceState({
    initialPillar: 'layouts',
    initialSubTab: 'gallery',
    eagerCatalogs: true,
    onStartLivePreview: onClose,
  });

  const [query, setQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('featured');
  const [layoutFilter, setLayoutFilter] = useState<LayoutTagFilter>('all');
  const [modCategoryFilter, setModCategoryFilter] = useState<ModCategoryFilter>('all');
  const [modRegionFilter, setModRegionFilter] = useState<ModRegionFilter>('all');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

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
      .map((entry) => ({
        kind: 'builtin' as const,
        id: entry.manifest.id,
        name: entry.manifest.name,
        author: entry.manifest.author || 'Kite Code',
        category: entry.manifest.category as ModCategory,
        runtimeKind: entry.manifest.runtimeKind,
        iconName: entry.manifest.iconName,
        allowedRegions: entry.manifest.allowedRegions,
        allowedSlots: entry.manifest.allowedSlots,
        defaultRegion: entry.manifest.defaultRegion,
        isEnabled: state.isModEnabled(entry.manifest.id),
        sizeBytes: 0,
        previewImageUrl: entry.manifest.previewImageUrl,
        previewImages: entry.manifest.previewImages,
        previewImageSha256: entry.manifest.previewImageSha256,
      }));

    const catalogItems = (state.modCatalog?.entries ?? [])
      .filter((entry) =>
        matchesModFilters(
          {
            id: entry.id,
            name: entry.name,
            description: entry.description,
            tags: entry.tags,
            category: entry.category,
            allowedRegions: entry.allowedRegions,
            allowedSlots: entry.allowedSlots,
          },
          query,
          modRegionFilter,
          modCategoryFilter
        )
      )
      .map((entry) => ({
        kind: 'catalog' as const,
        id: entry.id,
        name: entry.name,
        author: entry.author || 'Kite Code',
        category: entry.category,
        runtimeKind: entry.runtimeKind,
        iconName: entry.iconName,
        allowedRegions: entry.allowedRegions,
        allowedSlots: entry.allowedSlots,
        defaultRegion: entry.defaultRegion,
        isInstalled: entry.installed,
        isEnabled: state.isModEnabled(entry.id),
        hasUpdate: entry.updateAvailable,
        sizeBytes: entry.downloadSizeBytes || 0,
        previewImageUrl: entry.previewImageUrl,
        previewImages: entry.previewImages,
        previewImageSha256: entry.previewImageSha256,
      }));

    const merged = [...builtins, ...catalogItems];
    if (sortOrder === 'name') return merged.sort((a, b) => a.name.localeCompare(b.name));
    if (sortOrder === 'size') return merged.sort((a, b) => a.sizeBytes - b.sizeBytes);
    return merged;
  }, [officialBuiltInMods, state.modCatalog, state.isModEnabled, query, modRegionFilter, modCategoryFilter, sortOrder]);

  const galleryModPreviewIds = useMemo(
    () => filteredGalleryMods.map((item) => item.id),
    [filteredGalleryMods]
  );

  const layoutCount = (state.layoutCatalog?.entries.length ?? 0) + 1;
  const installedLayoutCount = state.installedLayouts.length + 1;
  const modCount = officialBuiltInMods.length + (state.modCatalog?.entries.length ?? 0);
  const installedModCount = state.availableMods.length;
  const footprintBytes =
    state.pillar === 'layouts' ? state.totalInstalledLayoutBytes : state.totalInstalledModBytes;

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
    state.pillar === 'layouts'
      ? state.layoutCatalogLoading || state.installedLayoutsLoading
      : state.modCatalogLoading || state.installedModsLoading;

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
                {state.pillar === 'layouts'
                  ? t('mktHeroTaglineLayouts')
                  : t('mktHeroTaglineMods')}
              </p>
            </div>

            <div className="mkt-hero__right">
              <p className="mkt-hero__copy">
                {state.pillar === 'layouts'
                  ? t('mktHeroCopyLayouts')
                  : t('mktHeroCopyMods')}
              </p>
              <div className="mkt-hero__actions">
                <button
                  type="button"
                  className="secondary-button mkt-refresh-btn"
                  data-testid="marketplace-refresh-btn"
                  disabled={isLoading}
                  onClick={state.handleRefreshAll}
                >
                  <RefreshCw aria-hidden="true" className={isLoading ? 'mkt-spin' : undefined} size={13} />
                  <span>{t('commonRefresh')}</span>
                </button>
              </div>
            </div>
          </header>

          {/* Tier 1: Pillar Tabs */}
          <div className="mkt-tier1" role="tablist" aria-label={t('mktExtensionTypeAria')}>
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
                  {state.pillar === 'layouts' ? layoutCount : modCount}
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
                  {state.pillar === 'layouts' ? installedLayoutCount : installedModCount}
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
                      state.pillar === 'layouts'
                        ? t('mktSearchLayoutsAria')
                        : t('mktSearchModsAria')
                    }
                    className="mkt-search__input"
                    data-testid="marketplace-search-input"
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      state.pillar === 'layouts'
                        ? t('mktSearchLayoutsPlaceholder')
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
    </section>
  );
};
