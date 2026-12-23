import type { CharacterPackCategory } from '../../../lib/ipc/characterPackCatalog';
import type { WallpaperCategory } from '../../../lib/ipc/wallpaperCatalog';
import { BUILT_IN_CANINE_ARCHETYPE_META } from '../../../lib/pack/characterPackRegistry';
import { STUDIO3D_BUILT_IN_PACK } from '../../../lib/pack/studio3dCharacterPacks';
import type { BrowserMarketplacePanelsMessageKey } from '../../../lib/i18n/messages/browserMarketplacePanels';
import type { ModCategoryFilter, ModRegionFilter } from '../settings/ModGalleryToolbar';

export type LayoutTagFilter = 'all' | 'board' | 'code' | 'review' | 'focus' | 'swarm';
export type CharacterCategoryFilter = 'all' | 'studio3d' | CharacterPackCategory;
export type WallpaperCategoryFilter = 'all' | WallpaperCategory;
export type SortOrder = 'featured' | 'name' | 'size';

export const WALLPAPER_CATEGORY_FILTERS: ReadonlyArray<{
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

export const CHARACTER_CATEGORY_FILTERS: ReadonlyArray<{
  id: CharacterCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterCharCatAll' },
  { id: 'studio3d', labelKey: 'mktFilterCharCatStudio3D' },
  { id: 'anime', labelKey: 'mktFilterCharCatAnime' },
  { id: 'monsters', labelKey: 'mktFilterCharCatMonsters' },
  { id: 'pets', labelKey: 'mktFilterCharCatPets' },
  { id: 'scifi', labelKey: 'mktFilterCharCatScifi' },
  { id: 'figurines', labelKey: 'mktFilterCharCatFigurines' },
  { id: 'fantasy', labelKey: 'mktFilterCharCatFantasy' },
];

export const BUILT_IN_CHARACTER_CARDS = [
  {
    id: STUDIO3D_BUILT_IN_PACK.id,
    name: STUDIO3D_BUILT_IN_PACK.name,
    author: STUDIO3D_BUILT_IN_PACK.author,
    description: STUDIO3D_BUILT_IN_PACK.description,
    category: STUDIO3D_BUILT_IN_PACK.category,
    engine: 'studio3d' as const,
    frameWidth: 64,
    frameHeight: 64,
    archetypes: STUDIO3D_BUILT_IN_PACK.archetypes,
  },
  {
    id: 'pack',
    name: 'The Pack',
    author: 'Kite Studio',
    description: '7 sculpted 3/4 canine guardians across all Kite archetypes.',
    category: 'pets' as CharacterPackCategory,
    engine: 'pixel' as const,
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
    engine: 'pixel' as const,
    frameWidth: 64,
    frameHeight: 48,
    archetypes: BUILT_IN_CANINE_ARCHETYPE_META,
  },
] as const;

export const LAYOUT_FILTERS: ReadonlyArray<{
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

export const MOD_CATEGORY_FILTERS: ReadonlyArray<{
  id: ModCategoryFilter;
  labelKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'all', labelKey: 'mktFilterModCatAll' },
  { id: 'workflow', labelKey: 'mktFilterModCatWorkflow' },
  { id: 'telemetry', labelKey: 'mktFilterModCatTelemetry' },
  { id: 'navigation', labelKey: 'mktFilterModCatNavigation' },
  { id: 'extension', labelKey: 'mktFilterModCatExtension' },
];

export const SORT_ROW_KEYS: ReadonlyArray<{
  id: SortOrder;
  titleKey: BrowserMarketplacePanelsMessageKey;
  detailKey: BrowserMarketplacePanelsMessageKey;
}> = [
  { id: 'featured', titleKey: 'mktSortFeaturedTitle', detailKey: 'mktSortFeaturedDetail' },
  { id: 'name', titleKey: 'mktSortNameTitle', detailKey: 'mktSortNameDetail' },
  { id: 'size', titleKey: 'mktSortSizeTitle', detailKey: 'mktSortSizeDetail' },
];

export const MOD_REGION_FILTERS: ReadonlyArray<{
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

export function matchesLayoutTagFilter(tags: readonly string[], id: string, filter: LayoutTagFilter): boolean {
  if (filter === 'all') return true;
  const hay = `${id} ${tags.join(' ')}`.toLowerCase();
  if (filter === 'board') return /board|kanban|plans|mission/.test(hay);
  if (filter === 'code') return /code|ide|workbench|cockpit/.test(hay);
  if (filter === 'review') return /review|diff|threads|inbox/.test(hay);
  if (filter === 'focus') return /focus|zen|studio|reading/.test(hay);
  if (filter === 'swarm') return /swarm|agent|mission|multi/.test(hay);
  return true;
}
