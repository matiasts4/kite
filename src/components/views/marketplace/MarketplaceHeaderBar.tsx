import React from 'react';
import { ArrowLeft, RefreshCw, Search, X } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { formatBytes } from '../settings/TemplateMarketplaceCards';
import type { GalleryPillar, GallerySubTab, ModCategoryFilter, ModRegionFilter } from '../settings/ModGalleryToolbar';
import {
  CHARACTER_CATEGORY_FILTERS,
  LAYOUT_FILTERS,
  MOD_CATEGORY_FILTERS,
  MOD_REGION_FILTERS,
  WALLPAPER_CATEGORY_FILTERS,
  type CharacterCategoryFilter,
  type LayoutTagFilter,
  type SortOrder,
  type WallpaperCategoryFilter,
} from './marketplaceFilters';

export interface MarketplaceHeaderBarProps {
  pillar: GalleryPillar;
  subTab: GallerySubTab;
  isLoading: boolean;
  footprintBytes: number;
  query: string;
  sortOrder: SortOrder;
  sortRows: SelectMenuRow[];
  layoutFilter: LayoutTagFilter;
  modCategoryFilter: ModCategoryFilter;
  modRegionFilter: ModRegionFilter;
  charCategoryFilter: CharacterCategoryFilter;
  wallCategoryFilter: WallpaperCategoryFilter;
  counts: {
    pluginCount: number;
    installedPluginCount: number;
    layoutCount: number;
    installedLayoutCount: number;
    modCount: number;
    installedModCount: number;
    characterCount: number;
    installedCharacterCount: number;
    wallpaperCount: number;
    installedWallpaperCount: number;
  };
  actionError: string | null;
  fallbackNotice: string | null;
  searchInputRef: React.RefObject<HTMLInputElement>;
  onClose: () => void;
  onRefresh: () => void;
  onSelectPillar: (pillar: GalleryPillar) => void;
  onSelectSubTab: (subTab: GallerySubTab) => void;
  onQueryChange: (query: string) => void;
  onSortOrderChange: (sortOrder: SortOrder) => void;
  onLayoutFilterChange: (filter: LayoutTagFilter) => void;
  onModCategoryFilterChange: (filter: ModCategoryFilter) => void;
  onModRegionFilterChange: (filter: ModRegionFilter) => void;
  onCharCategoryFilterChange: (filter: CharacterCategoryFilter) => void;
  onWallCategoryFilterChange: (filter: WallpaperCategoryFilter) => void;
  onDismissError: () => void;
  onDismissNotice: () => void;
}

export const MarketplaceHeaderBar: React.FC<MarketplaceHeaderBarProps> = ({
  pillar,
  subTab,
  isLoading,
  footprintBytes,
  query,
  sortOrder,
  sortRows,
  layoutFilter,
  modCategoryFilter,
  modRegionFilter,
  charCategoryFilter,
  wallCategoryFilter,
  counts,
  actionError,
  fallbackNotice,
  searchInputRef,
  onClose,
  onRefresh,
  onSelectPillar,
  onSelectSubTab,
  onQueryChange,
  onSortOrderChange,
  onLayoutFilterChange,
  onModCategoryFilterChange,
  onModRegionFilterChange,
  onCharCategoryFilterChange,
  onWallCategoryFilterChange,
  onDismissError,
  onDismissNotice,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);

  const pillarItems: ReadonlyArray<{ id: GalleryPillar; label: string; count: number }> = [
    { id: 'plugins', label: t('mktTabPlugins'), count: counts.pluginCount },
    { id: 'mods', label: t('mktTabMods'), count: counts.modCount },
    { id: 'layouts', label: t('mktTabLayouts'), count: counts.layoutCount },
    { id: 'characters', label: t('mktTabCharacters'), count: counts.characterCount },
    { id: 'wallpapers', label: t('mktTabWallpapers'), count: counts.wallpaperCount },
  ];

  const activeExploreCount =
    pillar === 'plugins'
      ? counts.pluginCount
      : pillar === 'layouts'
        ? counts.layoutCount
        : pillar === 'characters'
          ? counts.characterCount
          : pillar === 'wallpapers'
            ? counts.wallpaperCount
            : counts.modCount;

  const activeInstalledCount =
    pillar === 'plugins'
      ? counts.installedPluginCount
      : pillar === 'layouts'
        ? counts.installedLayoutCount
        : pillar === 'characters'
          ? counts.installedCharacterCount
          : pillar === 'wallpapers'
            ? counts.installedWallpaperCount
            : counts.installedModCount;

  return (
    <>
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
            {pillar === 'plugins'
              ? t('mktHeroTaglinePlugins')
              : pillar === 'layouts'
                ? t('mktHeroTaglineLayouts')
                : pillar === 'characters'
                  ? t('mktHeroTaglineCharacters')
                  : pillar === 'wallpapers'
                    ? t('mktHeroTaglineWallpapers')
                    : t('mktHeroTaglineMods')}
          </p>
        </div>

        <div className="mkt-hero__right">
          <p className="mkt-hero__copy">
            {pillar === 'plugins'
              ? t('mktHeroCopyPlugins')
              : pillar === 'layouts'
                ? t('mktHeroCopyLayouts')
                : pillar === 'characters'
                  ? t('mktHeroCopyCharacters')
                  : pillar === 'wallpapers'
                    ? t('mktHeroCopyWallpapers')
                    : t('mktHeroCopyMods')}
          </p>
          <div className="mkt-hero__actions">
            <button
              type="button"
              className="secondary-button mkt-refresh-btn"
              data-testid="marketplace-refresh-btn"
              disabled={isLoading}
              onClick={onRefresh}
            >
              <RefreshCw aria-hidden="true" className={isLoading ? 'mkt-spin' : undefined} size={13} />
              <span>{t('commonRefresh')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Tier 1: Pillar Switcher (Shared .ui-segmented + SegmentedIndicator) */}
      <div className="mkt-tier1">
        <div
          aria-label={t('mktExtensionTypeAria')}
          className="ui-segmented mkt-segmented mkt-segmented--pillars"
          role="tablist"
        >
          {pillarItems.map((item) => {
            const selected = pillar === item.id;
            return (
              <button
                key={item.id}
                aria-selected={selected}
                className="ui-segmented__item"
                data-testid={`marketplace-pillar-${item.id}`}
                onClick={() => onSelectPillar(item.id)}
                role="tab"
                type="button"
              >
                {selected && <SegmentedIndicator group="marketplace-pillar" />}
                <span>{item.label}</span>
                <span className="mkt-tab-count">{item.count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tier 2: Source Sub-tabs + Search + Sort */}
      <div className="mkt-tier2">
        <div
          aria-label={t('mktCatalogViewAria')}
          className="ui-segmented mkt-segmented mkt-segmented--source"
          role="tablist"
        >
          <button
            aria-selected={subTab === 'gallery'}
            className="ui-segmented__item"
            data-testid="marketplace-subtab-gallery"
            onClick={() => onSelectSubTab('gallery')}
            role="tab"
            type="button"
          >
            {subTab === 'gallery' && <SegmentedIndicator group="marketplace-subtab" />}
            <span>{t('mktSubTabExplore')}</span>
            <span className="mkt-tab-count">{activeExploreCount}</span>
          </button>
          <button
            aria-selected={subTab === 'installed'}
            className="ui-segmented__item"
            data-testid="marketplace-subtab-installed"
            onClick={() => onSelectSubTab('installed')}
            role="tab"
            type="button"
          >
            {subTab === 'installed' && <SegmentedIndicator group="marketplace-subtab" />}
            <span>{t('mktSubTabInstalled')}</span>
            <span className="mkt-tab-count">{activeInstalledCount}</span>
          </button>
        </div>

        {(subTab === 'gallery' || pillar === 'plugins' || pillar === 'mods' || pillar === 'layouts') && (
          <div className="mkt-controls">
            <label className="mkt-search">
              <Search aria-hidden="true" className="mkt-search__icon" size={13} />
              <input
                ref={searchInputRef}
                aria-label={
                  pillar === 'plugins'
                    ? t('mktSearchPluginsAria')
                    : pillar === 'layouts'
                      ? t('mktSearchLayoutsAria')
                      : pillar === 'characters'
                        ? t('mktSearchCharactersAria')
                        : pillar === 'wallpapers'
                          ? t('mktSearchWallpapersAria')
                          : t('mktSearchModsAria')
                }
                className="mkt-search__input"
                data-testid="marketplace-search-input"
                onChange={(e) => onQueryChange(e.target.value)}
                placeholder={
                  pillar === 'plugins'
                    ? t('mktSearchPluginsPlaceholder')
                    : pillar === 'layouts'
                      ? t('mktSearchLayoutsPlaceholder')
                      : pillar === 'characters'
                        ? t('mktSearchCharactersPlaceholder')
                        : pillar === 'wallpapers'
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
                  onClick={() => onQueryChange('')}
                  type="button"
                >
                  <X size={12} />
                </button>
              ) : (
                <kbd aria-hidden="true" className="mkt-search__kbd">/</kbd>
              )}
            </label>

            {pillar !== 'plugins' && subTab === 'gallery' ? (
              <div data-testid="marketplace-sort-select">
                <SelectMenu
                  className="mkt-sort-select"
                  label={t('mktSortGalleryLabel')}
                  minWidth={210}
                  onSelect={(next) => onSortOrderChange(next as SortOrder)}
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
      {subTab === 'gallery' && pillar === 'layouts' && (
        <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterLayoutsAria')}>
          {LAYOUT_FILTERS.map((chip) => (
            <button
              key={chip.id}
              aria-pressed={layoutFilter === chip.id}
              className={`mkt-chip${layoutFilter === chip.id ? ' mkt-chip--active' : ''}`}
              data-testid={`marketplace-layout-filter-${chip.id}`}
              onClick={() => onLayoutFilterChange(chip.id)}
              type="button"
            >
              {t(chip.labelKey)}
            </button>
          ))}
        </div>
      )}

      {pillar === 'mods' && (
        <div className="mkt-filter-bar mkt-filter-bar--split">
          <div className="mkt-filter-group" role="group" aria-label={t('mktFilterModCatAria')}>
            {MOD_CATEGORY_FILTERS.map((chip) => (
              <button
                key={chip.id}
                aria-pressed={modCategoryFilter === chip.id}
                className={`mkt-chip${modCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
                data-testid={`marketplace-mod-cat-${chip.id}`}
                onClick={() => onModCategoryFilterChange(chip.id)}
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
                onClick={() => onModRegionFilterChange(chip.id)}
                type="button"
              >
                {t(chip.labelKey)}
              </button>
            ))}
          </div>
        </div>
      )}

      {subTab === 'gallery' && pillar === 'characters' && (
        <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterCharCatAria')}>
          {CHARACTER_CATEGORY_FILTERS.map((chip) => (
            <button
              key={chip.id}
              aria-pressed={charCategoryFilter === chip.id}
              className={`mkt-chip${charCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
              data-testid={`marketplace-char-cat-${chip.id}`}
              onClick={() => onCharCategoryFilterChange(chip.id)}
              type="button"
            >
              {t(chip.labelKey)}
            </button>
          ))}
        </div>
      )}

      {subTab === 'gallery' && pillar === 'wallpapers' && (
        <div className="mkt-filter-bar" role="group" aria-label={t('mktFilterWallCatAria')}>
          {WALLPAPER_CATEGORY_FILTERS.map((chip) => (
            <button
              key={chip.id}
              aria-pressed={wallCategoryFilter === chip.id}
              className={`mkt-chip${wallCategoryFilter === chip.id ? ' mkt-chip--active' : ''}`}
              data-testid={`marketplace-wall-cat-${chip.id}`}
              onClick={() => onWallCategoryFilterChange(chip.id)}
              type="button"
            >
              {t(chip.labelKey)}
            </button>
          ))}
        </div>
      )}

      {actionError && (
        <div className="mkt-banner mkt-banner--error" role="alert">
          <span>{actionError}</span>
          <button
            aria-label={t('mktDismissErrorAria')}
            className="mkt-banner__close"
            onClick={onDismissError}
            type="button"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {fallbackNotice && (
        <div className="mkt-banner" role="status">
          <span>{fallbackNotice}</span>
          <button
            aria-label={t('mktDismissNoticeAria')}
            className="mkt-banner__close"
            onClick={onDismissNotice}
            type="button"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </>
  );
};
