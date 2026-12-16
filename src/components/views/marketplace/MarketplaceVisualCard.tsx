import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Code2,
  Columns3,
  GitCompareArrows,
  Inbox,
  LayoutGrid,
  LayoutTemplate,
  ListTodo,
} from 'lucide-react';
import {
  pickGalleryPreviewUrl,
  resolveExpectedPreviewSha256,
  resolvePrimaryModPreviewVariant,
  type GalleryPreviewImagesMap,
} from '../../../lib/ipc/galleryPreviews';
import type { TemplateWireframeDto } from '../../../lib/ipc/templateCatalog';
import type {
  ModCategory,
  ModExtensionSlot,
  ModIconName,
  ModRegion,
  ModRuntimeKind,
} from '../../../lib/mods/modTypes';
import type { EffectiveLayoutStructure, TemplateLayoutConfig } from '../../../lib/templates/templateSchema';
import { ModGlyph, getSlotCompactLabel } from '../settings/ModGalleryCards';
import { ModPreviewMini } from '../settings/ModPreviewMini';
import { WireframePreview } from '../settings/TemplateWireframePreview';
import { useGalleryPreviewImage } from '../settings/useGalleryPreviewImage';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

const MOD_CATEGORY_SHORT_KEYS: Record<ModCategory, BrowserMarketplacePanelsMessageKey> = {
  telemetry: 'mktFilterModCatTelemetry',
  workflow: 'mktFilterModCatWorkflow',
  navigation: 'mktFilterModCatNavigation',
  extension: 'mktFilterModCatExtension',
};

const LayoutGlyph: React.FC<{ id: string }> = ({ id }) => {
  switch (id) {
    case 'board':
      return <Columns3 aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'mission':
      return <LayoutGrid aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'plans':
      return <ListTodo aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'review':
      return <GitCompareArrows aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'threads':
      return <Inbox aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'workbench':
    case 'code-cockpit':
      return <Code2 aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'zen':
      return <BookOpen aria-hidden="true" size={15} strokeWidth={1.5} />;
    default:
      return <LayoutTemplate aria-hidden="true" size={15} strokeWidth={1.5} />;
  }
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
  previewImageSha256?: string | null;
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
  previewImageSha256,
  onOpenDetail,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const preferredVariant =
    (id === 'workbench' || id === 'code-cockpit') && previewImages?.code ? 'code' : 'default';
  const resolvedUrl = pickGalleryPreviewUrl({
    kind: 'layout',
    variant: preferredVariant,
    previewImages,
    previewImageUrl,
  });
  const expectedSha256 = resolveExpectedPreviewSha256({
    variant: preferredVariant,
    resolvedUrl,
    previewImageUrl,
    previewImageSha256,
  });

  const { containerRef, dataUrl } = useGalleryPreviewImage({
    kind: 'layout',
    id,
    variant: preferredVariant,
    previewUrl: resolvedUrl,
    expectedSha256,
  });
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedDataUrl(null);
  }, [dataUrl]);

  const showRealImg = Boolean(dataUrl && failedDataUrl !== dataUrl);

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
        aria-label={t('mktTilePreviewAria', { name })}
      >
        <div className="mkt-tile__media">
          {showRealImg ? (
            <img
              alt={t('mktTilePreviewImgAlt', { name })}
              className="mkt-tile__img"
              data-preview-variant={preferredVariant}
              decoding="async"
              loading="lazy"
              onError={() => setFailedDataUrl(dataUrl)}
              src={dataUrl!}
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

          <span className="mkt-tile__hover-cta" aria-hidden="true">
            <span>{t('mktTileInspect')}</span>
            <ArrowUpRight size={12} />
          </span>
        </div>

        <div className="mkt-tile__footer">
          <div className="mkt-tile__avatar" aria-hidden="true">
            <LayoutGlyph id={id} />
          </div>
          <div className="mkt-tile__identity">
            <div className="mkt-tile__title-row">
              <span className="mkt-tile__title">{name}</span>
              {badge && (
                <span className={`mkt-tile__status mkt-tile__status--${badgeTone}`}>
                  {badgeTone === 'active' && <Check aria-hidden="true" size={10} />}
                  <span>{badge}</span>
                </span>
              )}
            </div>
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
  allowedSlots?: readonly ModExtensionSlot[];
  defaultSlots?: readonly ModExtensionSlot[];
  defaultRegion: ModRegion;
  badge?: string | null;
  badgeTone?: 'active' | 'installed' | 'update' | 'official';
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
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
  allowedSlots,
  defaultSlots,
  defaultRegion,
  badge,
  badgeTone = 'official',
  previewImageUrl,
  previewImages,
  previewImageSha256,
  onOpenDetail,
}) => {
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
  const preferredVariant = resolvePrimaryModPreviewVariant({
    defaultRegion,
    allowedSlots,
    defaultSlots,
    previewImages,
  });
  const resolvedUrl = pickGalleryPreviewUrl({
    kind: 'mod',
    variant: preferredVariant,
    previewImages,
    previewImageUrl,
  });
  const expectedSha256 = resolveExpectedPreviewSha256({
    variant: preferredVariant,
    resolvedUrl,
    previewImageUrl,
    previewImageSha256,
  });

  const { containerRef, dataUrl } = useGalleryPreviewImage({
    kind: 'mod',
    id,
    variant: preferredVariant,
    previewUrl: resolvedUrl,
    expectedSha256,
  });
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedDataUrl(null);
  }, [dataUrl]);

  const showRealImg = Boolean(dataUrl && failedDataUrl !== dataUrl);

  const rawPrimarySlot = (defaultSlots?.[0] ?? allowedSlots?.[0] ?? defaultRegion) as string;
  const normalizedPrimarySlot: ModExtensionSlot =
    rawPrimarySlot === 'composer'
      ? 'composer.toolbar'
      : rawPrimarySlot === 'titlebar'
        ? 'titlebar.pill'
        : (rawPrimarySlot as ModExtensionSlot);
  const surfaceCueLabel = getSlotCompactLabel(normalizedPrimarySlot, locale);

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
        aria-label={t('mktTilePreviewAria', { name })}
      >
        <div className="mkt-tile__media">
          {showRealImg ? (
            <img
              alt={t('mktTilePreviewImgAlt', { name })}
              className="mkt-tile__img mkt-tile__img--spotlight"
              data-preview-variant={preferredVariant}
              decoding="async"
              loading="lazy"
              onError={() => setFailedDataUrl(dataUrl)}
              src={dataUrl!}
            />
          ) : (
            <div className="mkt-tile__fallback mkt-tile__fallback--mod" aria-hidden="true">
              <ModPreviewMini
                allowedRegions={allowedRegions}
                allowedSlots={allowedSlots}
                category={category}
                defaultRegion={defaultRegion}
                defaultSlots={defaultSlots}
                modId={id}
                name={name}
                previewImageSha256={previewImageSha256}
                runtimeKind={runtimeKind}
              />
            </div>
          )}

          <span className="mkt-tile__hover-cta" aria-hidden="true">
            <span>{t('mktTileInspect')}</span>
            <ArrowUpRight size={12} />
          </span>
        </div>

        <div className="mkt-tile__footer">
          <div className="mkt-tile__avatar" aria-hidden="true">
            <ModGlyph iconName={iconName} modId={id} />
          </div>
          <div className="mkt-tile__identity">
            <div className="mkt-tile__title-row">
              <span className="mkt-tile__title">{name}</span>
              {badge && (
                <span className={`mkt-tile__status mkt-tile__status--${badgeTone}`}>
                  {badgeTone === 'active' && <Check aria-hidden="true" size={10} />}
                  <span>{badge}</span>
                </span>
              )}
            </div>
            <div className="mkt-tile__subrow">
              <span className="mkt-tile__author">
                {author} · {t(MOD_CATEGORY_SHORT_KEYS[category])}
              </span>
              <span className="mkt-tile__meta-pill">{surfaceCueLabel}</span>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
};
