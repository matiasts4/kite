import React from 'react';
import type {
  InstalledTemplateDto,
  TemplateCatalogEntryDto,
  TemplateCatalogFetchResult,
} from '../../../lib/ipc/templateCatalog';
import {
  DEFAULT_KITE_TEMPLATE,
  type KiteTemplateManifest,
} from '../../../lib/templates/templateSchema';
import { AlertCircleIcon } from './icons';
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
  onMarkImageFailed,
  onQuickPreview,
}) => {
  if (subTab === 'installed') {
    return (
      <div className="tpl-marketplace__grid" data-testid="template-installed-grid">
        <DefaultTemplateCard
          applyLabel={selectedScope === 'global' ? 'Restablecer a Default' : 'Aplicar Default'}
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
          <div className="tpl-marketplace__empty">Cargando layouts locales...</div>
        )}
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
              Modo sin conexión: mostrando wireframes estructurales.{' '}
              {layoutCatalog.error ? `(${layoutCatalog.error})` : ''}
            </span>
          </div>
        </div>
      )}
      {layoutCatalogLoading && !layoutCatalog ? (
        <div className="tpl-marketplace__empty">Consultando catálogo de layouts...</div>
      ) : layoutCatalog && layoutCatalog.entries.length === 0 ? (
        <div className="tpl-marketplace__empty">
          {layoutCatalog.offline
            ? 'No se pudo conectar con la Galería. Tus layouts locales siguen disponibles en Instalados.'
            : 'No hay layouts disponibles en el catálogo en este momento.'}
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
