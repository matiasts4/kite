import React from 'react';
import { Sparkles } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest, type LayoutScopeBindings } from '../../../lib/templates/templateSchema';
import { filterLegacyV1InstalledLayouts } from '../../../lib/templates/legacyPacks';
import type { InstalledTemplateDto, TemplateCatalogEntryDto } from '../../../lib/ipc/templateCatalog';
import type { ModCatalogEntryDto, ModCatalogFetchResult } from '../../../lib/ipc/modCatalog';
import type { ModCategory, ModExtensionSlot, ModIconName, ModRegion, ModRuntimeKind } from '../../../lib/mods/modTypes';
import type { RegisteredModEntry } from '../../../lib/mods/modRegistry';
import type { GalleryPreviewImagesMap } from '../../../lib/ipc/galleryPreviews';
import type { GallerySubTab, ModCategoryFilter, ModRegionFilter } from '../settings/ModGalleryToolbar';
import { ModsPillarView } from '../settings/ModGalleryCards';
import {
  DefaultTemplateCard,
  InstalledTemplateCard,
  LayoutScopeBar,
  formatBytes,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
  type WorkspaceContextInfo,
} from '../settings/TemplateMarketplaceCards';
import { MarketplaceLayoutTile, MarketplaceModTile } from './MarketplaceVisualCard';

export interface FilteredGalleryModItem {
  kind: 'builtin' | 'catalog';
  id: string;
  name: string;
  author: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: readonly ModRegion[];
  allowedSlots?: readonly ModExtensionSlot[];
  defaultSlots?: readonly ModExtensionSlot[];
  defaultRegion: ModRegion;
  isInstalled?: boolean;
  isEnabled: boolean;
  hasUpdate?: boolean;
  sizeBytes: number;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
}

export interface MarketplaceTemplatesPillarProps {
  pillar: 'layouts' | 'mods';
  subTab: GallerySubTab;
  galleryLayoutCards: { includeDefault: boolean; entries: TemplateCatalogEntryDto[] };
  galleryLayoutPreviewIds: string[];
  installedLayouts: InstalledTemplateDto[];
  installedLayoutIds: string[];
  layoutCatalogById: Map<string, TemplateCatalogEntryDto>;
  manifestById: Map<string, KiteTemplateManifest>;
  activeTemplateId: string;
  selectedScope: SelectedLayoutScope;
  scopeBindings: LayoutScopeBindings;
  workspaceContext: WorkspaceContextInfo;
  busyPackId: string | null;
  failedImages: Record<string, boolean>;
  filteredGalleryMods: FilteredGalleryModItem[];
  officialBuiltInMods: RegisteredModEntry[];
  galleryModPreviewIds: string[];
  availableMods: RegisteredModEntry[];
  installedModsLoading: boolean;
  installedModSizeById: Map<string, number>;
  modCatalog: ModCatalogFetchResult | null;
  modCatalogById: Map<string, ModCatalogEntryDto>;
  modCatalogLoading: boolean;
  isLayoutActiveForScope: (id: string) => boolean;
  resolveLayoutName: (id: string) => string;
  getOptInsForLayout: (id: string) => LayoutApplyOptIns;
  setOptInsForLayout: (id: string, next: LayoutApplyOptIns) => void;
  isModEnabled: (id: string) => boolean;
  getModRegion: (id: string) => ModRegion | null | undefined;
  onSelectScope: (scope: SelectedLayoutScope) => void;
  onMarkImageFailed: (id: string) => void;
  onOpenQuickPreview: (
    source: 'layouts-catalog' | 'layouts-installed' | 'mods-catalog' | 'mods-installed',
    orderedIds: string[],
    activeId: string,
  ) => void;
  onApplyLayout: (id: string, optIns?: LayoutApplyOptIns) => void;
  onPreviewInstalledLayout: (id: string, name: string) => void;
  onInstallLayout: (entry: TemplateCatalogEntryDto, previewAfter: boolean) => void;
  onUninstallLayout: (id: string) => void;
  onCleanupLegacyLayouts: (ids: string[]) => void;
  onInstallMod: (entry: ModCatalogEntryDto, enableAfter: boolean) => void;
  onToggleMod: (id: string) => void;
  onSelectModRegion: (id: string, region: ModRegion) => void;
  onUninstallMod: (id: string) => void;
  onModSideloaded: () => void;
  onResetLayoutFilters: () => void;
  onResetModFilters: () => void;
  query?: string;
  modRegionFilter?: ModRegionFilter;
  modCategoryFilter?: ModCategoryFilter;
}

export const MarketplaceTemplatesPillar: React.FC<MarketplaceTemplatesPillarProps> = (props) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { pillar, subTab } = props;

  if (pillar === 'layouts' && subTab === 'gallery') {
    return (
      <div className="mkt-grid" data-testid="marketplace-layouts-grid">
        {props.galleryLayoutCards.includeDefault && (
          <MarketplaceLayoutTile
            author="Kite Code"
            badge={
              props.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id)
                ? t('mktBadgeActive')
                : t('mktBadgeBuiltIn')
            }
            badgeTone={props.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id) ? 'active' : 'official'}
            id={DEFAULT_KITE_TEMPLATE.id}
            layout={DEFAULT_KITE_TEMPLATE.layout}
            metaPill={t('mktMetaBase')}
            name={DEFAULT_KITE_TEMPLATE.name}
            onOpenDetail={() =>
              props.onOpenQuickPreview('layouts-catalog', props.galleryLayoutPreviewIds, DEFAULT_KITE_TEMPLATE.id)
            }
            previewImageSha256={DEFAULT_KITE_TEMPLATE.preview.previewImageSha256}
            previewImageUrl={DEFAULT_KITE_TEMPLATE.preview.previewImageUrl}
            previewImages={DEFAULT_KITE_TEMPLATE.preview.previewImages}
            subtitle={t('mktDefaultLayoutSubtitle')}
            swatches={DEFAULT_KITE_TEMPLATE.preview.swatches}
            wireframe={{}}
          />
        )}

        {props.galleryLayoutCards.entries.map((entry) => {
          const isActive = props.isLayoutActiveForScope(entry.id);
          const badge = isActive
            ? t('mktBadgeActive')
            : entry.updateAvailable
              ? t('mktBadgeUpdate')
              : entry.installed
                ? t('mktBadgeInstalled')
                : null;
          const badgeTone = isActive ? 'active' : entry.updateAvailable ? 'update' : 'installed';
          const subtitle = entry.tags.slice(0, 2).join(' · ') || t('mktCatalogLayoutFallbackSubtitle');
          return (
            <MarketplaceLayoutTile
              key={entry.id}
              author={entry.author || 'Kite Code'}
              badge={badge}
              badgeTone={badgeTone}
              id={entry.id}
              layout={props.manifestById.get(entry.id)?.layout}
              metaPill={formatBytes(entry.downloadSizeBytes)}
              name={entry.name}
              onOpenDetail={() =>
                props.onOpenQuickPreview('layouts-catalog', props.galleryLayoutPreviewIds, entry.id)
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

        {!props.galleryLayoutCards.includeDefault && props.galleryLayoutCards.entries.length === 0 && (
          <div className="mkt-empty">
            <Sparkles aria-hidden="true" size={18} />
            <p>{t('mktEmptyLayouts')}</p>
            <button className="secondary-button" onClick={props.onResetLayoutFilters} type="button">
              {t('commonResetFilters')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (pillar === 'layouts' && subTab === 'installed') {
    const normalizedQuery = (props.query ?? '').trim().toLowerCase();
    const filteredInstalledLayouts = props.installedLayouts.filter((pack) => {
      if (!normalizedQuery) return true;
      const hay = `${pack.name} ${pack.id} ${pack.description} ${pack.tags.join(' ')}`.toLowerCase();
      return hay.includes(normalizedQuery);
    });
    const showDefaultCard =
      !normalizedQuery ||
      'default estandar base kite standard'.includes(normalizedQuery) ||
      DEFAULT_KITE_TEMPLATE.description.toLowerCase().includes(normalizedQuery);
    const legacyPacks = filterLegacyV1InstalledLayouts(props.installedLayouts);
    return (
      <div className="mkt-installed-wrap">
        {legacyPacks.length > 0 && (
          <div className="mkt-banner" data-testid="legacy-v1-cleanup-banner" role="status">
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
              disabled={props.busyPackId !== null}
              onClick={() => props.onCleanupLegacyLayouts(legacyPacks.map((p) => p.id))}
              type="button"
            >
              {t('mktLegacyCleanupBtn')}
            </button>
          </div>
        )}
        <LayoutScopeBar
          activeTemplateId={props.activeTemplateId}
          onSelectScope={props.onSelectScope}
          resolveLayoutName={props.resolveLayoutName}
          scopeBindings={props.scopeBindings}
          selectedScope={props.selectedScope}
          workspaceContext={props.workspaceContext}
        />
        <div className="mkt-installed-grid" data-testid="marketplace-installed-layouts-grid">
          {showDefaultCard && (
            <DefaultTemplateCard
              applyLabel={
                props.selectedScope === 'global' ? t('mktResetToDefault') : t('mktApplyDefault')
              }
              busy={props.busyPackId !== null}
              isActive={props.isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id)}
              onApply={() => props.onApplyLayout(DEFAULT_KITE_TEMPLATE.id)}
              onImageError={props.onMarkImageFailed}
              onQuickPreview={() =>
                props.onOpenQuickPreview('layouts-installed', props.installedLayoutIds, DEFAULT_KITE_TEMPLATE.id)
              }
            />
          )}
          {filteredInstalledLayouts.map((pack) => (
            <InstalledTemplateCard
              key={pack.id}
              catalogEntry={props.layoutCatalogById.get(pack.id) ?? null}
              hasUpdate={Boolean(props.layoutCatalogById.get(pack.id)?.updateAvailable)}
              imageFailed={Boolean(props.failedImages[pack.id])}
              isActive={props.isLayoutActiveForScope(pack.id)}
              isBusy={props.busyPackId === pack.id}
              manifest={props.manifestById.get(pack.id) ?? null}
              onApply={(id, optIns) => props.onApplyLayout(id, optIns)}
              onChangeOptIns={(next) => props.setOptInsForLayout(pack.id, next)}
              onImageError={props.onMarkImageFailed}
              onPreview={(id, name) => props.onPreviewInstalledLayout(id, name)}
              onQuickPreview={() =>
                props.onOpenQuickPreview('layouts-installed', props.installedLayoutIds, pack.id)
              }
              onUninstall={(id) => props.onUninstallLayout(id)}
              onUpdate={(item) => {
                const entry = props.layoutCatalogById.get(item.id);
                if (entry) props.onInstallLayout(entry, false);
              }}
              optIns={props.getOptInsForLayout(pack.id)}
              pack={pack}
            />
          ))}
          {!showDefaultCard && filteredInstalledLayouts.length === 0 && (
            <div className="mkt-empty">
              <Sparkles aria-hidden="true" size={18} />
              <p>{t('mktEmptyLayouts')}</p>
              <button className="secondary-button" onClick={props.onResetLayoutFilters} type="button">
                {t('commonResetFilters')}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (pillar === 'mods' && subTab === 'gallery') {
    return (
      <div className="mkt-grid" data-testid="marketplace-mods-grid">
        {props.filteredGalleryMods.map((item) => {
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
                props.onOpenQuickPreview(
                  'mods-catalog',
                  props.galleryModPreviewIds,
                  item.id,
                )
              }
              previewImageSha256={item.previewImageSha256}
              previewImageUrl={item.previewImageUrl}
              previewImages={item.previewImages}
              runtimeKind={item.runtimeKind}
            />
          );
        })}

        {props.filteredGalleryMods.length === 0 && (
          <div className="mkt-empty">
            <Sparkles aria-hidden="true" size={18} />
            <p>{t('mktEmptyMods')}</p>
            <button className="secondary-button" onClick={props.onResetModFilters} type="button">
              {t('commonResetFilters')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mkt-installed-wrap">
      <ModsPillarView
        availableMods={props.availableMods}
        busyPackId={props.busyPackId}
        externalFilters={{
          query: props.query ?? '',
          regionFilter: props.modRegionFilter ?? 'all',
          categoryFilter: props.modCategoryFilter ?? 'all',
          onReset: props.onResetModFilters,
        }}
        getModRegion={props.getModRegion}
        installedModSizeById={props.installedModSizeById}
        installedModsLoading={props.installedModsLoading}
        isModEnabled={props.isModEnabled}
        modCatalog={props.modCatalog}
        modCatalogById={props.modCatalogById}
        modCatalogLoading={props.modCatalogLoading}
        onInstallMod={props.onInstallMod}
        onQuickPreviewMod={(activeId, orderedIds) =>
          props.onOpenQuickPreview('mods-installed', orderedIds, activeId)
        }
        onSelectRegion={props.onSelectModRegion}
        onSideloaded={props.onModSideloaded}
        onToggleMod={props.onToggleMod}
        onUninstallMod={props.onUninstallMod}
        subTab="installed"
        workspaceId={props.workspaceContext.currentWorkspaceId}
      />
    </div>
  );
};
