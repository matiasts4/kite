import React from 'react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import type {
  InstalledTemplateDto,
  TemplateCatalogEntryDto,
  TemplateCatalogFetchResult,
} from '../../../lib/ipc/templateCatalog';
import {
  DEFAULT_KITE_TEMPLATE,
  type KiteTemplateManifest,
} from '../../../lib/templates/templateSchema';
import { filterLegacyV1InstalledLayouts } from '../../../lib/templates/legacyPacks';
import { AlertCircleIcon, TrashIcon } from './icons';
import type { GallerySubTab } from './ModGalleryToolbar';
import {
  DefaultTemplateCard,
  InstalledTemplateCard,
  MarketplaceTemplateCard,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
} from './TemplateMarketplaceCards';

export interface LayoutsPillarViewProps {
  subTab: GallerySubTab;
  selectedScope: SelectedLayoutScope;
  busyPackId: string | null;
  failedImages: Record<string, boolean>;
  installedLayouts: InstalledTemplateDto[];
  installedLayoutsLoading: boolean;
  installedLayoutIds: string[];
  catalogLayoutIds: string[];
  layoutCatalog: TemplateCatalogFetchResult | null;
  layoutCatalogLoading: boolean;
  layoutCatalogById: Map<string, TemplateCatalogEntryDto>;
  manifestById: Map<string, KiteTemplateManifest>;
  isLayoutActiveForScope: (id: string) => boolean;
  getOptInsForLayout: (id: string) => LayoutApplyOptIns;
  onChangeOptInsForLayout: (id: string, next: LayoutApplyOptIns) => void;
  onApplyLayout: (id: string, optIns?: LayoutApplyOptIns) => void;
  onInstallLayout: (entry: TemplateCatalogEntryDto, previewAfter: boolean) => void;
  onPreviewLayout: (id: string, name: string) => void;
  onUninstallLayout: (id: string) => void;
  onCleanupLegacyLayouts?: (ids: string[]) => void;
  onMarkImageFailed: (id: string) => void;
  onQuickPreview: (
    source: 'layouts-installed' | 'layouts-catalog',
    orderedIds: string[],
    activeId: string
  ) => void;
}

export const LayoutsPillarView: React.FC<LayoutsPillarViewProps> = ({
  subTab,
  selectedScope,
  busyPackId,
  failedImages,
  installedLayouts,
  installedLayoutsLoading,
  installedLayoutIds,
  catalogLayoutIds,
  layoutCatalog,
  layoutCatalogLoading,
  layoutCatalogById,
  manifestById,
  isLayoutActiveForScope,
  getOptInsForLayout,
  onChangeOptInsForLayout,
  onApplyLayout,
  onInstallLayout,
  onPreviewLayout,
  onUninstallLayout,
  onCleanupLegacyLayouts,
  onMarkImageFailed,
  onQuickPreview,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);

  if (subTab === 'installed') {
    const legacyPacks = filterLegacyV1InstalledLayouts(installedLayouts);
    const legacyNames = legacyPacks.map((p) => p.name).join(', ');
    return (
      <div className="tpl-marketplace">
        {legacyPacks.length > 0 && (
          <div
            className="tpl-marketplace__banner tpl-marketplace__banner--notice"
            data-testid="legacy-v1-cleanup-banner"
            role="status"
          >
            <div className="tpl-marketplace__banner-copy">
              <span className="tpl-marketplace__banner-title">
                <AlertCircleIcon aria-hidden="true" size={14} />{' '}
                {legacyPacks.length === 1
                  ? t('legacyDetectedSingle', { names: legacyNames })
                  : t('legacyDetectedPlural', { count: legacyPacks.length, names: legacyNames })}
              </span>
              <span>{t('legacyBannerDesc')}</span>
            </div>
            {onCleanupLegacyLayouts && (
              <div className="tpl-marketplace__banner-actions">
                <button
                  className="secondary-button tpl-marketplace__banner-btn"
                  data-testid="cleanup-legacy-v1-btn"
                  disabled={busyPackId !== null}
                  onClick={() => onCleanupLegacyLayouts(legacyPacks.map((p) => p.id))}
                  type="button"
                >
                  <TrashIcon aria-hidden="true" size={12} />
                  <span>{t('cleanupLegacyBtn')}</span>
                </button>
              </div>
            )}
          </div>
        )}
        <div className="tpl-marketplace__grid" data-testid="template-installed-grid">
          <DefaultTemplateCard
            applyLabel={selectedScope === 'global' ? t('resetToDefault') : t('applyDefault')}
            busy={busyPackId !== null}
            isActive={isLayoutActiveForScope(DEFAULT_KITE_TEMPLATE.id)}
            onApply={() => onApplyLayout(DEFAULT_KITE_TEMPLATE.id)}
            onImageError={onMarkImageFailed}
            onQuickPreview={() =>
              onQuickPreview('layouts-installed', installedLayoutIds, DEFAULT_KITE_TEMPLATE.id)
            }
          />
          {installedLayouts.map((pack) => (
            <InstalledTemplateCard
              key={pack.id}
              catalogEntry={layoutCatalogById.get(pack.id) ?? null}
              hasUpdate={Boolean(layoutCatalogById.get(pack.id)?.updateAvailable)}
              imageFailed={Boolean(failedImages[pack.id])}
              isActive={isLayoutActiveForScope(pack.id)}
              isBusy={busyPackId === pack.id}
              manifest={manifestById.get(pack.id) ?? null}
              onApply={(id, optIns) => onApplyLayout(id, optIns)}
              onChangeOptIns={(next) => onChangeOptInsForLayout(pack.id, next)}
              onImageError={onMarkImageFailed}
              onPreview={(id, name) => onPreviewLayout(id, name)}
              onQuickPreview={() => onQuickPreview('layouts-installed', installedLayoutIds, pack.id)}
              onUninstall={(id) => onUninstallLayout(id)}
              onUpdate={(item) => {
                const entry = layoutCatalogById.get(item.id);
                if (entry) onInstallLayout(entry, false);
              }}
              optIns={getOptInsForLayout(pack.id)}
              pack={pack}
            />
          ))}
          {installedLayoutsLoading && installedLayouts.length === 0 && (
            <div className="tpl-marketplace__empty">{t('loadingLocalLayouts')}</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="tpl-marketplace">
      {layoutCatalog?.offline && (
        <div
          className="tpl-marketplace__banner tpl-marketplace__banner--notice"
          data-testid="template-marketplace-offline-notice"
        >
          <div className="tpl-marketplace__banner-copy">
            <AlertCircleIcon aria-hidden="true" size={14} />
            <span>
              {t('offlineLayoutsNotice')}{' '}
              {layoutCatalog.error ? `(${layoutCatalog.error})` : ''}
            </span>
          </div>
        </div>
      )}
      {layoutCatalogLoading && !layoutCatalog ? (
        <div className="tpl-marketplace__empty">{t('fetchingLayoutCatalog')}</div>
      ) : layoutCatalog && layoutCatalog.entries.length === 0 ? (
        <div className="tpl-marketplace__empty">
          {layoutCatalog.offline
            ? t('offlineLayoutCatalogEmpty')
            : t('emptyLayoutCatalog')}
        </div>
      ) : (
        <div className="tpl-marketplace__grid" data-testid="template-marketplace-grid">
          {(layoutCatalog?.entries ?? []).map((entry) => (
            <MarketplaceTemplateCard
              key={entry.id}
              entry={entry}
              imageFailed={Boolean(failedImages[entry.id])}
              isActive={isLayoutActiveForScope(entry.id)}
              isBusy={busyPackId === entry.id}
              manifest={manifestById.get(entry.id) ?? null}
              offline={Boolean(layoutCatalog?.offline)}
              onApply={(id, optIns) => onApplyLayout(id, optIns)}
              onChangeOptIns={(next) => onChangeOptInsForLayout(entry.id, next)}
              onImageError={onMarkImageFailed}
              onInstall={(item, previewAfter) => onInstallLayout(item, previewAfter)}
              onPreview={(id, name) => onPreviewLayout(id, name)}
              onQuickPreview={() => onQuickPreview('layouts-catalog', catalogLayoutIds, entry.id)}
              optIns={getOptInsForLayout(entry.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
};
