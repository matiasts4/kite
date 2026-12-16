import React from 'react';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import type { ModCategory, ModExtensionSlot, ModRegion } from '../../../lib/mods/modTypes';
import { SearchIcon, XIcon } from './icons';

export type GalleryPillar = 'plugins' | 'layouts' | 'mods' | 'characters' | 'wallpapers';
export type GallerySubTab = 'installed' | 'gallery';
export type ModRegionFilter = 'all' | 'titlebar' | 'dock' | 'sidebar' | 'status-bar' | 'composer';
export type ModCategoryFilter = 'all' | ModCategory;

export const GALLERY_INITIAL_PILLAR_KEY = 'kite.gallery.initialPillar';
export const GALLERY_INITIAL_SUBTAB_KEY = 'kite.gallery.initialSubTab';

const REGION_FILTER_KEYS: ReadonlyArray<readonly [ModRegionFilter, SettingsCustomizationMessageKey]> = [
  ['all', 'filterAll'],
  ['titlebar', 'filterTitlebar'],
  ['dock', 'filterDock'],
  ['sidebar', 'filterSidebar'],
  ['status-bar', 'filterStatusBar'],
  ['composer', 'filterComposer'],
];

const CATEGORY_FILTER_KEYS: ReadonlyArray<readonly [ModCategoryFilter, SettingsCustomizationMessageKey]> = [
  ['all', 'filterAll'],
  ['telemetry', 'catTelemetry'],
  ['workflow', 'catWorkflow'],
  ['navigation', 'catNavigation'],
  ['extension', 'catExtension'],
];

const SIDEBAR_SLOT_KEYS = new Set<string>([
  'sidebar', 'sidebar.top-bar', 'sidebar.mod-dock', 'sidebar.footer-slot',
  'thread-row.badge', 'workspace-row.badge', 'agent-row.badge',
]);

function readAndClearStorageKey(key: string): string | null {
  if (typeof window === 'undefined') return null;
  let value: string | null = null;
  for (const store of [window.sessionStorage, window.localStorage]) {
    try {
      const found = store?.getItem(key);
      if (!value && found) value = found;
      store?.removeItem(key);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  }
  return value;
}

export function consumeGalleryDeepLinkHints(): {
  pillar: GalleryPillar | null;
  subTab: GallerySubTab | null;
} {
  const rawPillar = readAndClearStorageKey(GALLERY_INITIAL_PILLAR_KEY);
  const rawSubTab = readAndClearStorageKey(GALLERY_INITIAL_SUBTAB_KEY);
  return {
    pillar:
      rawPillar === 'plugins' ||
      rawPillar === 'mods' ||
      rawPillar === 'layouts' ||
      rawPillar === 'characters' ||
      rawPillar === 'wallpapers'
        ? rawPillar
        : null,
    subTab: rawSubTab === 'gallery' || rawSubTab === 'installed' ? rawSubTab : null,
  };
}

export interface FilterableModShape {
  id: string;
  name: string;
  description: string;
  category: ModCategory;
  tags: readonly string[];
  allowedRegions: readonly ModRegion[];
  allowedSlots?: readonly ModExtensionSlot[];
}

export function matchesModFilters(
  item: FilterableModShape,
  query: string,
  regionFilter: ModRegionFilter,
  categoryFilter: ModCategoryFilter
): boolean {
  if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
  if (regionFilter !== 'all') {
    const slots = new Set<string>([...item.allowedRegions, ...(item.allowedSlots ?? [])]);
    if (regionFilter === 'titlebar' && !slots.has('titlebar.pill')) return false;
    if (regionFilter === 'dock' && !slots.has('right-dock') && !slots.has('bottom-drawer')) return false;
    if (regionFilter === 'sidebar' && !Array.from(slots).some((s) => SIDEBAR_SLOT_KEYS.has(s))) return false;
    if (regionFilter === 'status-bar' && !slots.has('status-bar')) return false;
    if (regionFilter === 'composer' && !slots.has('composer.toolbar')) return false;
  }
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return true;
  return (
    item.name.toLowerCase().includes(trimmed) ||
    item.description.toLowerCase().includes(trimmed) ||
    item.id.toLowerCase().includes(trimmed) ||
    item.tags.some((tag) => tag.toLowerCase().includes(trimmed))
  );
}

export interface ModGalleryToolbarProps {
  query: string;
  regionFilter: ModRegionFilter;
  categoryFilter: ModCategoryFilter;
  onQueryChange: (next: string) => void;
  onRegionChange: (next: ModRegionFilter) => void;
  onCategoryChange: (next: ModCategoryFilter) => void;
  onReset: () => void;
}

export const ModGalleryToolbar: React.FC<ModGalleryToolbarProps> = ({
  query, regionFilter, categoryFilter, onQueryChange, onRegionChange, onCategoryChange, onReset,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const hasFilters = query.trim().length > 0 || regionFilter !== 'all' || categoryFilter !== 'all';

  return (
    <div className="mod-gallery-toolbar" data-testid="mod-gallery-toolbar">
      <div className="mod-gallery-toolbar__search-row">
        <div className="mod-gallery-toolbar__search">
          <SearchIcon className="mod-gallery-toolbar__search-icon" size={14} />
          <input
            aria-label={t('searchModsAria')}
            className="ui-field mod-gallery-toolbar__search-input"
            data-testid="mod-gallery-search"
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault();
                onQueryChange('');
              }
            }}
            placeholder={t('searchModsPlaceholder')}
            type="search"
            value={query}
          />
          {query.length > 0 && (
            <button
              aria-label={t('clearSearchModsAria')}
              className="ghost-button mod-gallery-toolbar__clear-search"
              onClick={() => onQueryChange('')}
              type="button"
            >
              <XIcon size={12} />
            </button>
          )}
        </div>
        {hasFilters && (
          <button className="ghost-button mod-gallery-toolbar__reset-btn" onClick={onReset} type="button">
            {t('clearFiltersBtn')}
          </button>
        )}
      </div>

      <div className="mod-gallery-toolbar__filters">
        <div
          aria-label={t('filterRegionAria')}
          className="mod-gallery-toolbar__chip-group"
          data-testid="mod-gallery-region-filters"
          role="group"
        >
          <span className="mod-gallery-toolbar__group-label">{t('filterRegionLabel')}</span>
          {REGION_FILTER_KEYS.map(([id, labelKey]) => (
            <button
              key={id}
              aria-pressed={regionFilter === id}
              className="mod-gallery-toolbar__chip"
              data-filter-region={id}
              onClick={() => onRegionChange(id)}
              type="button"
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        <div
          aria-label={t('filterCategoryAria')}
          className="mod-gallery-toolbar__chip-group"
          data-testid="mod-gallery-category-filters"
          role="group"
        >
          <span className="mod-gallery-toolbar__group-label">{t('filterCategoryLabel')}</span>
          {CATEGORY_FILTER_KEYS.map(([id, labelKey]) => (
            <button
              key={id}
              aria-pressed={categoryFilter === id}
              className="mod-gallery-toolbar__chip"
              data-filter-category={id}
              onClick={() => onCategoryChange(id)}
              type="button"
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
