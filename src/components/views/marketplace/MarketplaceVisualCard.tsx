import React from 'react';
import { ArrowUpRight, Check, LayoutTemplate, Sparkles } from 'lucide-react';
import {
  pickGalleryPreviewUrl,
  type GalleryPreviewImagesMap,
} from '../../../lib/ipc/galleryPreviews';
import type { TemplateWireframeDto } from '../../../lib/ipc/templateCatalog';
import type { ModCategory, ModIconName, ModRegion, ModRuntimeKind } from '../../../lib/mods/modTypes';
import type { EffectiveLayoutStructure, TemplateLayoutConfig } from '../../../lib/templates/templateSchema';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import { ModGlyph } from '../settings/ModGalleryCards';
import { ModPreviewMini } from '../settings/ModPreviewMini';
import { WireframePreview } from '../settings/TemplateWireframePreview';
import { useGalleryPreviewImage } from '../settings/useGalleryPreviewImage';

const MOD_CATEGORY_SHORT: Record<ModCategory, string> = {
  telemetry: 'Telemetría',
  workflow: 'Flujo',
  navigation: 'Navegación',
  extension: 'Extensión',
};

export interface MarketplaceLayoutTileProps {
  id: string;
  name: string;
  author: string;
  subtitle: string;
  badge?: string | null;
  badgeTone?: 'active' | 'installed' | 'update' | 'official';
  metaPill?: string;
  wireframe: TemplateWireframeDto;
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null;
  swatches?: string[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  onOpenDetail: () => void;
}

export const MarketplaceLayoutTile: React.FC<MarketplaceLayoutTileProps> = ({
  id,
  name,
  author,
  subtitle,
  badge,
  badgeTone = 'official',
  metaPill,
  wireframe,
  layout,
  swatches,
  previewImageUrl,
  previewImages,
  onOpenDetail,
}) => {
  const preferredVariant = id === 'code-cockpit' && previewImages?.code ? 'code' : 'default';
  const resolvedUrl = pickGalleryPreviewUrl({
    kind: 'layout',
    variant: preferredVariant,
    previewImages,
    previewImageUrl,
  });

  const { containerRef, dataUrl } = useGalleryPreviewImage({
    kind: 'layout',
    id,
    variant: preferredVariant,
    previewUrl: resolvedUrl,
  });

  return (
    <article
      ref={containerRef}
      className="mkt-tile"
      data-testid={`marketplace-layout-tile-${id}`}
    >
      <button
        type="button"
        className="mkt-tile__trigger"
        onClick={onOpenDetail}
        aria-label={`Ver vista previa y detalle de ${name}`}
      >
        <div className="mkt-tile__media">
          {dataUrl ? (
            <img
              alt={`Vista previa implementada de ${name}`}
              className="mkt-tile__img"
              decoding="async"
              loading="lazy"
              src={dataUrl}
            />
          ) : (
            <div className="mkt-tile__fallback">
              <WireframePreview
                allowRemoteImage={false}
                id={id}
                imageFailed={true}
                layout={layout}
                name={name}
                onImageError={() => {}}
                swatches={swatches ?? []}
                wireframe={wireframe}
              />
            </div>
          )}

          {badge && (
            <span className={`mkt-tile__status mkt-tile__status--${badgeTone}`}>
              {badgeTone === 'active' && <Check aria-hidden="true" size={11} />}
              <span>{badge}</span>
            </span>
          )}

          <span className="mkt-tile__hover-cta" aria-hidden="true">
            <span>Inspeccionar</span>
            <ArrowUpRight size={12} />
          </span>
        </div>

        <div className="mkt-tile__footer">
          <div className="mkt-tile__avatar" aria-hidden="true">
            <LayoutTemplate size={15} />
          </div>
          <div className="mkt-tile__identity">
            <span className="mkt-tile__title">{name}</span>
            <div className="mkt-tile__subrow">
              <span className="mkt-tile__author">
                {author} · {subtitle}
              </span>
              {metaPill && <span className="mkt-tile__meta-pill">{metaPill}</span>}
            </div>
          </div>
        </div>
      </button>
    </article>
  );
};

export interface MarketplaceModTileProps {
  id: string;
  name: string;
  author: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: readonly ModRegion[];
  defaultRegion: ModRegion;
  badge?: string | null;
  badgeTone?: 'active' | 'installed' | 'update' | 'official';
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  onOpenDetail: () => void;
}

export const MarketplaceModTile: React.FC<MarketplaceModTileProps> = ({
  id,
  name,
  author,
  category,
  runtimeKind,
  iconName,
  allowedRegions,
  defaultRegion,
  badge,
  badgeTone = 'official',
  previewImageUrl,
  previewImages,
  onOpenDetail,
}) => {
  const resolvedUrl = pickGalleryPreviewUrl({
    kind: 'mod',
    variant: 'default',
    previewImages,
    previewImageUrl,
  });

  const { containerRef, dataUrl } = useGalleryPreviewImage({
    kind: 'mod',
    id,
    variant: 'default',
    previewUrl: resolvedUrl,
  });

  const runtimeLabel =
    runtimeKind === 'sandboxed-mcp'
      ? 'MCP'
      : runtimeKind === 'sandboxed-sidecar'
        ? 'Sidecar'
        : hasModRenderer(id) || id === 'show'
          ? 'Interactivo'
          : 'Declarativo';

  return (
    <article
      ref={containerRef}
      className="mkt-tile"
      data-testid={`marketplace-mod-tile-${id}`}
    >
      <div
        role="button"
        tabIndex={0}
        className="mkt-tile__trigger"
        onClick={onOpenDetail}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onOpenDetail();
          }
        }}
        aria-label={`Ver vista previa y detalle de ${name}`}
      >
        <div className="mkt-tile__media">
          {dataUrl ? (
            <img
              alt={`Vista previa implementada de ${name}`}
              className="mkt-tile__img"
              decoding="async"
              loading="lazy"
              src={dataUrl}
            />
          ) : (
            <div className="mkt-tile__fallback mkt-tile__fallback--mod" aria-hidden="true">
              <ModPreviewMini
                allowedRegions={allowedRegions}
                category={category}
                defaultRegion={defaultRegion}
                modId={id}
                name={name}
                runtimeKind={runtimeKind}
              />
            </div>
          )}

          {badge && (
            <span className={`mkt-tile__status mkt-tile__status--${badgeTone}`}>
              {badgeTone === 'active' && <Check aria-hidden="true" size={11} />}
              {badgeTone === 'official' && <Sparkles aria-hidden="true" size={10} />}
              <span>{badge}</span>
            </span>
          )}

          <span className="mkt-tile__hover-cta" aria-hidden="true">
            <span>Inspeccionar</span>
            <ArrowUpRight size={12} />
          </span>
        </div>

        <div className="mkt-tile__footer">
          <div className="mkt-tile__avatar" aria-hidden="true">
            <ModGlyph iconName={iconName} />
          </div>
          <div className="mkt-tile__identity">
            <span className="mkt-tile__title">{name}</span>
            <div className="mkt-tile__subrow">
              <span className="mkt-tile__author">
                {author} · {MOD_CATEGORY_SHORT[category]}
              </span>
              <span className="mkt-tile__meta-pill">{runtimeLabel}</span>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
};
